/**
 * Asks ICA about the shopping list in the background, slowly, so the store
 * comparison fills in on its own and ICA isn't asked too much at once.
 * Runs while the app is open. When ICA asks us to wait (202), the job pauses
 * for several minutes instead of retrying; if ICA asks again right after the
 * pause, it stops until later (or until someone presses "Försök igen").
 *
 * Queries come in priority order: those the product index has no answer for
 * first (rows are waiting for them), then refreshes of indexed answers, the
 * most expensive item first. A refresh is skipped while the answer is younger
 * than ICA_REFRESH_AFTER.
 *
 * Nothing waits forever: a query ICA answers with an error (or not at all) is
 * asked again once and then given up for this session, so the rows waiting
 * for it are left without a product and the page offers to try again.
 */
import { create } from 'zustand'
import { cachedIca, icaBatch, icaQueryAt, IcaRateLimited, ICA_REFRESH_AFTER } from '../api/ica'
import { byPriority, queryKey } from '../api/productIndex'

const BATCH = 8
const GAP_MS = 6_000            // between batches
const RETRY_GAP_MS = 30_000     // after an error that wasn't "wait"
const COOLDOWN_MS = 5 * 60_000  // after ICA says "wait"
const BLOCKED_MS = 20 * 60_000  // ICA said "wait" again right after a pause: stop until then
const MAX_TRIES = 2             // per query and session, before giving it up

export interface IcaQuery {
  q: string
  /** The index had an answer when it was queued (so this is a refresh). */
  indexed: boolean
  /** What the item costs (kr). */
  cost: number
}

interface IcaPrefetch {
  store: string | null
  /** Waiting queries, in the order they'll be asked. */
  queue: IcaQuery[]
  total: number
  done: number
  /** Epoch ms until which we're waiting because ICA asked us to. */
  pausedUntil: number | null
  /** Epoch ms until which we don't ask ICA at all (it kept asking us to wait). */
  blockedUntil: number | null
  /** Queries given up this session (ICA answered with errors), for the current store. */
  failed: string[]
  running: boolean
  error: string | null
  /** Add queries for a store (others are dropped). Starts the job if needed. */
  want: (store: string, queries: Array<string | { q: string; cost?: number }>) => void
  /** Someone pressed "Försök igen": forget given-up queries and a stop, then ask again. */
  retry: (store: string) => void
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const clock = (ms: number) => new Date(ms).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })

/** Answered by ICA recently enough that asking again is pointless. */
const isFresh = (store: string, q: string) => Date.now() - icaQueryAt(store, q) < ICA_REFRESH_AFTER

/** Failed attempts per "store|query" this session. */
const tries = new Map<string, number>()

/** Queries rows are waiting for (the index has no answer yet). */
export function missingCount(p: Pick<IcaPrefetch, 'queue'>): number {
  return p.queue.filter(e => !e.indexed).length
}

/** ICA won't be asked about this query again this session (it kept failing). */
export function icaGaveUp(store: string, q: string): boolean {
  const p = useIcaPrefetch.getState()
  return p.store === store && p.failed.includes(queryKey(q))
}

/** We're not asking ICA at all for now: it kept asking us to wait. */
export function icaBlocked(): boolean {
  const until = useIcaPrefetch.getState().blockedUntil
  return !!until && until > Date.now()
}

export const useIcaPrefetch = create<IcaPrefetch>((set, get) => ({
  store: null, queue: [], total: 0, done: 0, pausedUntil: null, blockedUntil: null, failed: [], running: false, error: null,

  want: (store, queries) => {
    const s = get()
    const failed = s.store === store ? new Set(s.failed) : new Set<string>()
    const merged = new Map((s.store === store ? s.queue : []).map(e => [e.q, e]))
    for (const w of queries) {
      const { q: raw, cost = 0 } = typeof w === 'string' ? { q: w } : w
      const q = queryKey(raw)
      if (!q || failed.has(q)) continue
      const indexed = !!cachedIca(store, q)
      if (indexed && isFresh(store, q)) continue
      const prev = merged.get(q)
      merged.set(q, prev
        ? { q, indexed: prev.indexed && indexed, cost: Math.max(prev.cost, cost) }
        : { q, indexed, cost })
    }
    const queue = [...merged.values()].sort(byPriority)
    if (s.store !== store) set({ store, queue, total: queue.length, done: 0, error: null, failed: [] })
    else set({ queue, total: s.done + queue.length })
    if (!get().running && get().queue.length && !icaBlocked()) void run()
  },

  retry: (store) => {
    for (const key of [...tries.keys()]) if (key.startsWith(`${store}|`)) tries.delete(key)
    set(s => ({ blockedUntil: null, error: null, ...(s.store === store ? { failed: [] } : {}) }))
  },
}))

async function run() {
  useIcaPrefetch.setState({ running: true })
  // ICA said "wait" on the last call: a second "wait" right after the pause stops the job.
  let limitedLast = false
  try {
    for (;;) {
      const { store, queue } = useIcaPrefetch.getState()
      if (!store || icaBlocked()) break
      // Answered meanwhile (e.g. a search in the row editor): nothing to ask.
      const batch = queue.filter(e => !(cachedIca(store, e.q) && isFresh(store, e.q))).slice(0, BATCH)
      if (!batch.length) { useIcaPrefetch.setState({ queue: [] }); break }
      let limited = false
      let failed: string[] = []
      let gap = GAP_MS
      try {
        failed = (await icaBatch(store, batch.map(e => e.q))).failed
        limitedLast = false
        useIcaPrefetch.setState({ pausedUntil: null, error: failed.length ? 'ICA svarade inte på alla sökningar.' : null })
      } catch (e) {
        if (e instanceof IcaRateLimited) {
          limited = true
          if (limitedLast) {
            const until = Date.now() + BLOCKED_MS
            useIcaPrefetch.setState({
              blockedUntil: until, pausedUntil: null, queue: [],
              error: `ICA spärrar automatiska sökningar just nu. Försök igen efter kl ${clock(until)}.`,
            })
            break
          }
          limitedLast = true
          const until = Date.now() + COOLDOWN_MS
          useIcaPrefetch.setState({ pausedUntil: until })
          await sleep(COOLDOWN_MS)
          gap = 0
        } else {
          // The whole call failed (timeout, Worker down): every query in it counts as a failed try.
          failed = batch.map(e => e.q)
          useIcaPrefetch.setState({ error: e instanceof Error ? e.message : String(e) })
          gap = RETRY_GAP_MS
        }
      }
      // Give up queries that keep failing, so the rows waiting for them stop waiting.
      const givenUp: string[] = []
      for (const q of failed) {
        const key = `${store}|${q}`
        const n = (tries.get(key) ?? 0) + 1
        tries.set(key, n)
        if (n >= MAX_TRIES) givenUp.push(q)
      }
      const asked = new Set(batch.map(e => e.q))
      const dropped = new Set(givenUp)
      useIcaPrefetch.setState(s => {
        if (s.store !== store) return {}
        // Drop what's answered and what's given up. A refresh ICA didn't answer
        // (other than "wait") is dropped too: the indexed answer stands until the next visit.
        const queue = s.queue.filter(e => !(cachedIca(store, e.q) && isFresh(store, e.q))
          && !dropped.has(e.q)
          && !(!limited && e.indexed && asked.has(e.q)))
        return { queue, done: s.total - queue.length, failed: givenUp.length ? [...new Set([...s.failed, ...givenUp])] : s.failed }
      })
      if (gap) await sleep(gap)
    }
  } finally {
    useIcaPrefetch.setState({ running: false, pausedUntil: null })
  }
}
