/**
 * ICA — product search with prices (ICA Handla), cart hand-off and
 * shopping-list hand-off. See docs/ica.md.
 *
 * Search + prices go through the recipe-proxy Worker (`/ica/search`), which
 * keeps an anonymous ICA Handla session for the CSRF-protected price lookup.
 * In dev the Vite server runs the same code under `/ica-api`. Filling the
 * cart or the list needs the user's own ICA login, so those steps run on
 * ICA's pages via the bookmarklet in shops.ts.
 */

import { createProductIndex, queryKey, type IndexData, type ProductIndex } from './productIndex'

const PROD_WORKER = 'https://matplanering-recipe-proxy.emil-arvidsson.workers.dev/ica'
export const ICA_HANDLA = 'https://handlaprivatkund.ica.se'
export const DEFAULT_ICA_STORE = { id: '1003415', name: 'Maxi ICA Stormarknad Häggvik' }

export interface IcaProduct {
  id: string                 // product UUID (used by the cart)
  retailerProductId: string  // ICA article number
  name: string
  brand: string
  packSize: string           // e.g. "0.5L", "1kg"
  price: number
  unitPrice: string
  country: string
  available: boolean
  offers: string[]           // e.g. ["3 för 56 kr"]
  image?: string
}

function base(): string {
  return import.meta.env.DEV ? '/ica-api' : PROD_WORKER
}

/** ICA asked us to slow down (its firewall answered 202). */
export class IcaRateLimited extends Error {
  constructor() { super('ICA ber oss vänta en stund innan fler sökningar') }
}

/** A call that hangs (ICA holding the connection) must not stall the list: give up after this. */
const TIMEOUT_MS = 45_000

async function getJson<T>(path: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(base() + path, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    throw new Error(name === 'TimeoutError' || name === 'AbortError' ? 'ICA svarade inte i tid' : 'Kunde inte nå ICA')
  }
  const data = await res.json().catch(() => ({})) as T & { error?: string; rateLimited?: boolean }
  if (res.status === 429 || data.rateLimited) throw new IcaRateLimited()
  if (!res.ok) throw new Error(`ICA svarade inte (${res.status}${data.error ? `: ${data.error}` : ''})`)
  return data
}

// ── Product index (this browser), one per ICA store since prices differ ──
//
// Every product ICA returns is indexed by id, and every search as its list of
// ids (see productIndex.ts). Lookups answer from the index however old it is;
// the background fetch in icaPrefetch asks ICA again, slowly, in priority order.

/** The Worker keeps ICA's answers for 12 h, so asking again sooner gives the same answer. */
export const ICA_REFRESH_AFTER = 12 * 3600_000
const LEGACY_KEY = 'matplanering-ica-search-v1'
const indexes = new Map<string, ProductIndex<IcaProduct>>()

/** The cache before the index: product lists per "store|query", kept 3 days. */
function migrateLegacy(store: string): IndexData<IcaProduct> | undefined {
  try {
    const old = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? 'null') as Record<string, { at: number; products: IcaProduct[] }> | null
    if (!old) return undefined
    const data: IndexData<IcaProduct> = { products: {}, queries: {} }
    let found = false
    for (const [key, { at, products }] of Object.entries(old).sort((a, b) => a[1].at - b[1].at)) {
      const cut = key.indexOf('|')
      if (key.slice(0, cut) !== store) continue
      found = true
      for (const p of products) data.products[p.id] = { p, at }
      data.queries[key.slice(cut + 1)] = { ids: products.map(p => p.id), at }
      delete old[key]
    }
    if (Object.keys(old).length) localStorage.setItem(LEGACY_KEY, JSON.stringify(old))
    else localStorage.removeItem(LEGACY_KEY)
    return found ? data : undefined
  } catch {
    return undefined
  }
}

function icaIndex(store: string): ProductIndex<IcaProduct> {
  let index = indexes.get(store)
  if (!index) {
    index = createProductIndex<IcaProduct>({ name: `ica-${store}`, storageKey: `matplan.ica.index.v1.${store}`, migrate: () => migrateLegacy(store) })
    indexes.set(store, index)
  }
  return index
}

/** Indexed products for a query in one store (however old), or undefined if ICA hasn't been asked yet. */
export function cachedIca(store: string, query: string): IcaProduct[] | undefined {
  return icaIndex(store).query(query)
}

/** When ICA last answered this query for this store (0 = never). */
export function icaQueryAt(store: string, query: string): number {
  return icaIndex(store).queryAt(query)
}

/** Called with this store's ICA products whose data changed (e.g. a new price). */
export function onIcaUpdate(store: string, fn: (changed: IcaProduct[]) => void): () => void {
  return icaIndex(store).subscribe(fn)
}

/**
 * Ask ICA about up to 10 queries in one call (they share one price lookup),
 * indexed or not. Answers go into the index. Throws IcaRateLimited if ICA
 * wants us to wait; queries answered before that are still indexed.
 * Returns the queries ICA answered with an error (they're not indexed).
 */
export async function icaBatch(store: string, queries: string[]): Promise<{ failed: string[] }> {
  const qs = [...new Set(queries.map(queryKey).filter(Boolean))].slice(0, 10)
  if (!qs.length) return { failed: [] }
  const d = await getJson<{ results: Array<{ q: string; products?: IcaProduct[]; error?: string; rateLimited?: boolean }> }>(
    `/batch?store=${store}&limit=8&${qs.map(q => `q=${encodeURIComponent(q)}`).join('&')}`,
  )
  let limited = false
  const answered = new Set<string>()
  for (const r of d.results ?? []) {
    if (r.products) { icaIndex(store).put(r.products, r.q); answered.add(queryKey(r.q)) }
    else if (r.rateLimited) limited = true
  }
  if (limited) throw new IcaRateLimited()
  return { failed: qs.filter(q => !answered.has(q)) }
}

/**
 * Products for a query in one store, with that store's prices: from the index
 * when it has them, else straight from ICA (someone is waiting). Refreshing
 * indexed answers is left to the slow background fetch (icaPrefetch).
 */
export async function searchIca(store: string, query: string, limit = 8): Promise<IcaProduct[]> {
  if (!cachedIca(store, query)) {
    const { failed } = await icaBatch(store, [query])
    if (failed.length) throw new Error('ICA svarade inte på sökningen. Försök igen om en stund.')
  }
  return (cachedIca(store, query) ?? []).filter(x => x.available).slice(0, limit)
}

/** Specific products (e.g. earlier choices) in one store. They're indexed too. */
export async function icaProducts(store: string, ids: string[]): Promise<IcaProduct[]> {
  if (ids.length === 0) return []
  const d = await getJson<{ products: IcaProduct[] }>(`/products?store=${store}&ids=${ids.join(',')}`)
  const products = d.products ?? []
  icaIndex(store).put(products)
  return products
}

/** Bytes-safe base64 for JSON with å/ä/ö (read back by the bookmarklet). */
export function toBase64Json(value: unknown): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify(value))))
}

/** ICA Handla basket page carrying the plan, read by the bookmarklet. */
export function icaCartHandoffUrl(store: string, lines: Array<{ productId: string; quantity: number }>): string {
  return `${ICA_HANDLA}/stores/${store}/basket#matplan=${toBase64Json(lines.map(l => [l.productId, l.quantity]))}`
}

/** ica.se shopping-list page carrying the list name and rows, read by the bookmarklet. */
export function icaListHandoffUrl(listName: string, rows: string[]): string {
  return `https://www.ica.se/inkopslista/#matplanlista=${toBase64Json({ n: listName, r: rows })}`
}

export function icaCartClaudePrompt(store: string, lines: Array<{ productId: string; quantity: number; label: string }>): string {
  return [
    `Lägg följande produkter i min ICA Handla-varukorg (butik ${store}, jag är inloggad på handlaprivatkund.ica.se i Chrome).`,
    `Gör det med ett anrop från en flik på ${ICA_HANDLA}/stores/${store}/:`,
    `POST /stores/${store}/api/cart/v1/carts/active/apply-quantity med body [{"productId":…,"quantity":…}]`,
    'och header x-csrf-token = session.csrf.token i sidans window.__INITIAL_STATE__ (inline-skriptet).',
    'quantity läggs till det som redan finns i korgen. Lägg inte en beställning.',
    '',
    JSON.stringify(lines.map(l => ({ productId: l.productId, quantity: l.quantity, vara: l.label }))),
  ].join('\n')
}

export function icaListClaudePrompt(listName: string, rows: string[]): string {
  return [
    `Lägg följande varor i min ICA-inköpslista "${listName}" (jag är inloggad på ica.se i Chrome).`,
    'Från en flik på www.ica.se: hämta token med GET /api/user/information (accessToken),',
    'sedan med Authorization: Bearer <token> mot https://apim-pub.gw.ica.se/sverige/digx/shopping-list/v1/api:',
    `finns listan i GET /list/all, lägg till varje rad som saknas med POST /list/{id}/row {"text":…};`,
    `annars skapa den med POST /list {"name":"${listName}","rows":[{"text":…}]}.`,
    '',
    JSON.stringify(rows),
  ].join('\n')
}
