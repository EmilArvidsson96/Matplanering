/**
 * Product index: every product a store API call returns is kept in this
 * browser (by id, plus which products each search returned), so the next
 * lookup is answered at once from the index. The store is then asked again in
 * the background and the index updated: index first, store after.
 *
 * Calls to a store go through its queue, in this order:
 *  1. lookups the index has no answer for (someone is waiting for them),
 *  2. refreshes of indexed answers, the most expensive item first.
 *
 * The index is shared between devices through matplanering-data by
 * store/productSync.ts (exportData / merge below).
 */

export interface IndexedProduct {
  id: string | number
  price: number
}

interface StoredProduct<P> { p: P; at: number }
interface StoredQuery { ids: Array<string | number>; at: number }
export interface IndexData<P> { products: Record<string, StoredProduct<P>>; queries: Record<string, StoredQuery> }

export interface ProductIndex<P extends IndexedProduct> {
  /** An indexed product, however old. */
  product: (id: P['id']) => P | undefined
  /** When the store last returned this product (0 = never). */
  productAt: (id: P['id']) => number
  /** The products a search returned (store order), or undefined if not indexed. */
  query: (q: string) => P[] | undefined
  /** When the store last answered this search (0 = never). */
  queryAt: (q: string) => number
  /** Store an answer from the store: the products, and the search they came from. */
  put: (products: P[], q?: string) => void
  /** Called with the products whose data changed (new products included). */
  subscribe: (fn: (changed: P[]) => void) => () => void
  /** Called when a store answer changed this index (products or a search's hits). */
  watch: (fn: () => void) => () => void
  /** The newest part of the index: up to maxProducts, and the searches whose products are all in it. */
  exportData: (maxProducts: number, maxQueries: number) => IndexData<P>
  /** Take the entries another copy (another device) has newer answers for. */
  merge: (other: IndexData<P>) => void
}

export const queryKey = (q: string) => q.trim().toLowerCase()

// Every index by name ("mathem", "willys", "ica-<store>"), for the sync.
const registry = new Map<string, ProductIndex<IndexedProduct>>()
const registryListeners = new Set<(name: string, index: ProductIndex<IndexedProduct>) => void>()

/** Called for every index, those that exist now and those created later (ICA's are per store). */
export function onIndex(fn: (name: string, index: ProductIndex<IndexedProduct>) => void): () => void {
  for (const [name, index] of registry) fn(name, index)
  registryListeners.add(fn)
  return () => { registryListeners.delete(fn) }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * A persistent index in localStorage. Oldest entries go first when it's full.
 * `migrate` fills a new index from an older cache format (once).
 */
export function createProductIndex<P extends IndexedProduct>(opts: {
  /** Name in matplanering-data: products/<name>.json. */
  name: string
  storageKey: string
  maxProducts?: number
  maxQueries?: number
  migrate?: () => IndexData<P> | undefined
}): ProductIndex<P> {
  const maxProducts = opts.maxProducts ?? 2500
  const maxQueries = opts.maxQueries ?? 600
  const data = load()
  const listeners = new Set<(changed: P[]) => void>()
  const watchers = new Set<() => void>()
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  function load(): IndexData<P> {
    try {
      const raw = localStorage.getItem(opts.storageKey)
      if (raw) {
        const d = JSON.parse(raw) as IndexData<P>
        if (d && d.products && d.queries) return d
      }
    } catch { /* blocked or broken: start empty */ }
    const migrated = opts.migrate?.()
    if (migrated) {
      setTimeout(save, 0)
      return migrated
    }
    return { products: {}, queries: {} }
  }

  function prune(factor = 1) {
    const cut = <T extends { at: number }>(map: Record<string, T>, max: number) => {
      const keys = Object.keys(map)
      const keep = Math.floor(max * factor)
      if (keys.length <= keep) return
      keys.sort((a, b) => map[a].at - map[b].at)
      for (const k of keys.slice(0, keys.length - keep)) delete map[k]
    }
    cut(data.products, maxProducts)
    cut(data.queries, maxQueries)
  }

  function save() {
    prune()
    try {
      localStorage.setItem(opts.storageKey, JSON.stringify(data))
    } catch {
      // Storage full: keep the newer part and try once more. It's only a speed-up.
      prune(0.6)
      try { localStorage.setItem(opts.storageKey, JSON.stringify(data)) } catch { /* memory only */ }
    }
  }

  function saveSoon() {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(save, 500)
  }

  function notify(changed: P[]) {
    if (changed.length) for (const fn of listeners) fn(changed)
  }

  const index: ProductIndex<P> = {
    product: id => data.products[String(id)]?.p,
    productAt: id => data.products[String(id)]?.at ?? 0,
    query: q => {
      const hit = data.queries[queryKey(q)]
      if (!hit) return undefined
      const list = hit.ids.map(id => data.products[String(id)]?.p)
      // A product was pruned: treat the search as not indexed so it's fetched again.
      return list.every(Boolean) ? (list as P[]) : undefined
    },
    queryAt: q => data.queries[queryKey(q)]?.at ?? 0,
    put: (products, q) => {
      const now = Date.now()
      const changed: P[] = []
      for (const p of products) {
        const key = String(p.id)
        const old = data.products[key]?.p
        if (!old || !same(old, p)) changed.push(p)
        data.products[key] = { p, at: now }
      }
      let hitsChanged = false
      if (q !== undefined) {
        const key = queryKey(q)
        const ids = products.map(p => p.id)
        hitsChanged = !same(data.queries[key]?.ids, ids)
        data.queries[key] = { ids, at: now }
      }
      saveSoon()
      notify(changed)
      if (changed.length || hitsChanged) for (const fn of watchers) fn()
    },
    subscribe: fn => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    watch: fn => {
      watchers.add(fn)
      return () => { watchers.delete(fn) }
    },
    exportData: (maxProducts, maxQueries) => {
      const newest = <T extends { at: number }>(map: Record<string, T>) =>
        Object.entries(map).sort((a, b) => b[1].at - a[1].at)
      const products = Object.fromEntries(newest(data.products).slice(0, maxProducts))
      const queries = Object.fromEntries(newest(data.queries)
        .filter(([, v]) => v.ids.every(id => products[String(id)]))
        .slice(0, maxQueries))
      return { products, queries }
    },
    merge: other => {
      if (!other?.products || !other.queries) return
      const changed: P[] = []
      for (const [key, theirs] of Object.entries(other.products)) {
        const mine = data.products[key]
        if (mine && mine.at >= theirs.at) continue
        if (!mine || !same(mine.p, theirs.p)) changed.push(theirs.p)
        data.products[key] = theirs
      }
      for (const [key, theirs] of Object.entries(other.queries)) {
        const mine = data.queries[key]
        if (!mine || mine.at < theirs.at) data.queries[key] = theirs
      }
      saveSoon()
      notify(changed)
    },
  }
  registry.set(opts.name, index as unknown as ProductIndex<IndexedProduct>)
  for (const fn of registryListeners) fn(opts.name, index as unknown as ProductIndex<IndexedProduct>)
  return index
}

// ── Call queue ─────────────────────────────────────────────────────────────

export interface StoreCall {
  /** Same key = same call: queued once, shared by everyone asking. */
  key: string
  /** The index already has an answer (so this is a refresh nobody waits for). */
  indexed: boolean
  /** What the item costs (kr), so expensive items are refreshed first. */
  cost: number
}

/** Not indexed first, then the most expensive first. */
export function byPriority(a: Pick<StoreCall, 'indexed' | 'cost'>, b: Pick<StoreCall, 'indexed' | 'cost'>): number {
  return Number(a.indexed) - Number(b.indexed) || b.cost - a.cost
}

export interface CallQueue {
  add: <T>(call: StoreCall, run: () => Promise<T>) => Promise<T>
}

/**
 * Runs store calls a few at a time, in priority order. Calls added in the
 * same tick are sorted together before any of them starts.
 */
export function createCallQueue(concurrency: number): CallQueue {
  type Job = StoreCall & { run: () => Promise<unknown>; done: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }
  const waiting = new Map<string, Job>()
  const running = new Map<string, Promise<unknown>>()
  let scheduled = false

  function schedule() {
    if (scheduled) return
    scheduled = true
    setTimeout(pump, 0)
  }

  function pump() {
    scheduled = false
    while (running.size < concurrency && waiting.size) {
      const job = [...waiting.values()].sort(byPriority)[0]
      waiting.delete(job.key)
      running.set(job.key, job.done)
      job.run().then(job.resolve, job.reject).finally(() => {
        running.delete(job.key)
        schedule()
      })
    }
  }

  return {
    add: <T>(call: StoreCall, run: () => Promise<T>) => {
      const inFlight = running.get(call.key)
      if (inFlight) return inFlight as Promise<T>
      const queued = waiting.get(call.key)
      if (queued) {
        queued.indexed &&= call.indexed
        queued.cost = Math.max(queued.cost, call.cost)
        return queued.done as Promise<T>
      }
      let resolve!: (v: unknown) => void, reject!: (e: unknown) => void
      const done = new Promise<unknown>((res, rej) => { resolve = res; reject = rej })
      waiting.set(call.key, { ...call, run, done, resolve, reject })
      schedule()
      return done as Promise<T>
    },
  }
}

/**
 * Index first: an indexed answer comes back at once and the store is asked
 * again in the background (unless it answered within `refreshAfter`).
 * Without an answer the call is queued ahead of every refresh and awaited.
 */
export function indexFirst<T>(queue: CallQueue, o: {
  key: string
  hit: T | undefined
  /** When the store last answered (0 = never). */
  at: number
  refreshAfter: number
  cost: number
  fetch: () => Promise<T>
}): Promise<T> {
  if (o.hit !== undefined) {
    if (Date.now() - o.at >= o.refreshAfter) {
      queue.add({ key: o.key, indexed: true, cost: o.cost }, o.fetch).catch(() => { /* the indexed answer stands */ })
    }
    return Promise.resolve(o.hit)
  }
  return queue.add({ key: o.key, indexed: false, cost: o.cost }, o.fetch)
}
