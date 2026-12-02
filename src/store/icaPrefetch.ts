/**
 * Asks ICA about the shopping list in the background, slowly, so the store
 * comparison fills in on its own and ICA isn't asked too much at once.
 * Runs while the app is open. When ICA asks us to wait (202), the job pauses
 * for several minutes instead of retrying.
 *
 * Queries come in priority order: those the product index has no answer for
 * first (rows are waiting for them), then refreshes of indexed answers, the
 * most expensive item first. A refresh is skipped while the answer is younger
 * than ICA_REFRESH_AFTER.
 */
import { create } from 'zustand'
import { cachedIca, icaBatch, icaQueryAt, IcaRateLimited, ICA_REFRESH_AFTER } from '../api/ica'
import { byPriority, queryKey } from '../api/productIndex'

const BATCH = 8
const GAP_MS = 6_000            // between batches
const COOLDOWN_MS = 5 * 60_000  // after ICA says "wait"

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
  running: boolean
  error: string | null
  /** Add queries for a store (others are dropped). Starts the job if needed. */
  want: (store: string, queries: Array<string | { q: string; cost?: number }>) => void
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Answered by ICA recently enough that asking again is pointless. */
const isFresh = (store: string, q: string) => Date.now() - icaQueryAt(store, q) < ICA_REFRESH_AFTER

/** Queries rows are waiting for (the index has no answer yet). */
export function missingCount(p: Pick<IcaPrefetch, 'queue'>): number {
  return p.queue.filter(e => !e.indexed).length
}

export const useIcaPrefetch = create<IcaPrefetch>((set, get) => ({
  store: null, queue: [], total: 0, done: 0, pausedUntil: null, running: false, error: null,

  want: (store, queries) => {
    const s = get()
    const merged = new Map((s.store === store ? s.queue : []).map(e => [e.q, e]))
    for (const w of queries) {
      const { q: raw, cost = 0 } = typeof w === 'string' ? { q: w } : w
      const q = queryKey(raw)
      if (!q) continue
      const indexed = !!cachedIca(store, q)
      if (indexed && isFresh(store, q)) continue
      const prev = merged.get(q)
      merged.set(q, prev
        ? { q, indexed: prev.indexed && indexed, cost: Math.max(prev.cost, cost) }
        : { q, indexed, cost })
    }
    const queue = [...merged.values()].sort(byPriority)
    if (s.store !== store) set({ store, queue, total: queue.length, done: 0, error: null })
    else set({ queue, total: s.done + queue.length })
    if (!get().running && get().queue.length) void run()
  },
}))

async function run() {
  useIcaPrefetch.setState({ running: true })
  try {
    for (;;) {
      const { store, queue } = useIcaPrefetch.getState()
      if (!store) break
      // Answered meanwhile (e.g. a search in the row editor): nothing to ask.
      const batch = queue.filter(e => !(cachedIca(store, e.q) && isFresh(store, e.q))).slice(0, BATCH)
      if (!batch.length) { useIcaPrefetch.setState({ queue: [] }); break }
      let limited = false
      try {
        await icaBatch(store, batch.map(e => e.q))
        useIcaPrefetch.setState({ pausedUntil: null, error: null })
      } catch (e) {
        if (e instanceof IcaRateLimited) {
          limited = true
          const until = Date.now() + COOLDOWN_MS
          useIcaPrefetch.setState({ pausedUntil: until })
          await sleep(COOLDOWN_MS)
        } else {
          useIcaPrefetch.setState({ error: e instanceof Error ? e.message : String(e) })
          await sleep(30_000)
        }
      }
      const asked = new Set(batch.map(e => e.q))
      useIcaPrefetch.setState(s => {
        if (s.store !== store) return {}
        // Drop what's answered. A refresh ICA didn't answer (other than "wait")
        // is dropped too: the indexed answer stands until the next visit.
        const queue = s.queue.filter(e => !(cachedIca(store, e.q) && isFresh(store, e.q)) && !(!limited && e.indexed && asked.has(e.q)))
        return { queue, done: s.total - queue.length }
      })
      await sleep(GAP_MS)
    }
  } finally {
    useIcaPrefetch.setState({ running: false, pausedUntil: null })
  }
}
