/**
 * Mathem (Oda platform) — product search and cart hand-off.
 *
 * Search is public (no login) but the API sends no CORS headers, so in
 * production it goes through the recipe-proxy Worker and in dev through the
 * Vite proxy (`/mathem-api`). Adding to the cart needs the user's Mathem
 * session + CSRF token, so that step runs on mathem.se itself, via the
 * bookmarklet below (or Claude driving Chrome). See docs/mathem-cart.md.
 */

import { createProductIndex, createCallQueue, indexFirst, queryKey, type IndexData } from './productIndex'

const PROD_PROXY = 'https://matplanering-recipe-proxy.emil-arvidsson.workers.dev/?url='
const MATHEM = 'https://www.mathem.se'

export interface MathemProduct {
  id: number
  name: string          // full_name, e.g. "Arla Köket® Vispgrädde 36%"
  packSize: string      // name_extra, e.g. "5 dl"
  price: number         // SEK per pack
  unitPrice: string     // e.g. "48.00 kr/l"
  /** Comparison price as a number (kr per kg/l/st), NaN when missing. */
  unitPriceValue: number
  onSale: boolean
  /** Store labels, e.g. "Lactose free", "Från Sverige", "Ekologisk". */
  tags: string[]
  imageUrl?: string
  url: string
}

interface RawProduct {
  id: number
  full_name: string
  name_extra?: string
  gross_price: string
  gross_unit_price?: string
  unit_price_quantity_abbreviation?: string
  promotion?: { title?: string } | null
  discount?: { is_discounted?: boolean } | null
  availability?: { is_available?: boolean }
  client_classifiers?: Array<{ name?: string }>
  images?: Array<{ thumbnail?: { url?: string } }>
  front_url?: string
}

function apiUrl(path: string): string {
  return import.meta.env.DEV
    ? `/mathem-api${path}`
    : PROD_PROXY + encodeURIComponent(MATHEM + path)
}

function toProduct(a: RawProduct): MathemProduct {
  return {
    id: a.id,
    name: a.full_name,
    packSize: a.name_extra ?? '',
    price: Number(a.gross_price),
    unitPrice: a.gross_unit_price
      ? `${a.gross_unit_price} kr/${a.unit_price_quantity_abbreviation ?? ''}`
      : '',
    unitPriceValue: Number(a.gross_unit_price ?? NaN),
    // "Prismatch" is also a promotion but not an offer, so only count real discounts.
    onSale: !!a.discount?.is_discounted || /extrapris/i.test(a.promotion?.title ?? ''),
    tags: (a.client_classifiers ?? []).map(c => c.name ?? '').filter(n => n && !/färskvarugaranti/i.test(n)),
    imageUrl: a.images?.[0]?.thumbnail?.url,
    url: a.front_url ?? `${MATHEM}/se/products/${a.id}/`,
  }
}

// ── Product index (this browser) ─────────────────────────────────────────
//
// Every product Mathem returns is indexed by id, and every search as its list
// of ids (see productIndex.ts). Lookups answer from the index at once and then
// ask Mathem again in the background, so prices stay current without waiting.

const index = createProductIndex<MathemProduct>({ name: 'mathem', storageKey: 'matplan.mathem.index.v1', migrate: migrateV3 })
const calls = createCallQueue(4)
/** Don't ask Mathem again about something it answered this recently. */
const REFRESH_AFTER = 15 * 60_000

/** The cache before the index: products by id and searches as id lists. */
function migrateV3(): IndexData<MathemProduct> | undefined {
  try {
    const products = JSON.parse(localStorage.getItem('matplan.mathem.products.v3') ?? 'null') as Record<string, MathemProduct & { seenAt: number }> | null
    const searches = JSON.parse(localStorage.getItem('matplan.mathem.searches.v3') ?? 'null') as Record<string, { ids: number[]; at: number }> | null
    localStorage.removeItem('matplan.mathem.products.v3')
    localStorage.removeItem('matplan.mathem.searches.v3')
    if (!products) return undefined
    return {
      products: Object.fromEntries(Object.entries(products).map(([id, { seenAt, ...p }]) => [id, { p, at: seenAt }])),
      queries: searches ?? {},
    }
  } catch {
    return undefined
  }
}

/** An indexed product, if any. */
export function cachedProduct(id: number): MathemProduct | undefined {
  return index.product(id)
}

/** Indexed hits for a query, if any. */
export function cachedMathem(query: string, limit = 8): MathemProduct[] | undefined {
  return index.query(query)?.slice(0, limit)
}

/** Called with Mathem products whose data changed (e.g. a new price). */
export const onMathemUpdate = index.subscribe

async function fetchSearch(q: string): Promise<MathemProduct[]> {
  const res = await fetch(apiUrl(`/api/v1/search/mixed/?q=${encodeURIComponent(q)}`), { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`Mathem-sök misslyckades (${res.status})`)
  const data = await res.json() as { items?: Array<{ type: string; attributes: RawProduct }> }
  const list = (data.items ?? [])
    .filter(i => i.type === 'product' && i.attributes.availability?.is_available !== false)
    .map(i => toProduct(i.attributes))
    .slice(0, 20)
  index.put(list, q)
  return list
}

async function fetchProduct(id: number): Promise<MathemProduct | null> {
  try {
    const res = await fetch(apiUrl(`/api/v1/products/${id}/`), { headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const raw = await res.json() as RawProduct & { attributes?: RawProduct }
    const a = raw.full_name ? raw : raw.attributes
    if (!a?.id || !a.full_name) return null
    const p = toProduct(a)
    index.put([p])
    return p
  } catch {
    return null
  }
}

/**
 * Available products for a query, in Mathem's ranking order. From the index
 * when it has them (then refreshed in the background), else from Mathem.
 * `cost` (kr) is what the item costs, so expensive items are refreshed first.
 */
export async function searchMathem(query: string, limit = 8, cost?: number): Promise<MathemProduct[]> {
  const q = queryKey(query)
  const hit = index.query(q)
  const list = await indexFirst(calls, {
    key: `search:${q}`, hit, at: index.queryAt(q), refreshAfter: REFRESH_AFTER,
    cost: cost ?? hit?.[0]?.price ?? 0,
    fetch: () => fetchSearch(q),
  })
  return list.slice(0, limit)
}

/** One product by id: from the index when we have it (then refreshed in the background), else from Mathem. */
export async function getMathemProduct(id: number, cost?: number): Promise<MathemProduct | null> {
  const hit = index.product(id)
  return indexFirst<MathemProduct | null>(calls, {
    key: `product:${id}`, hit, at: index.productAt(id), refreshAfter: REFRESH_AFTER,
    cost: cost ?? hit?.price ?? 0,
    fetch: () => fetchProduct(id),
  })
}

// ── Cart hand-off ──────────────────────────────────────────────────────────

export interface CartLine { productId: number; quantity: number }

/** Mathem cart URL carrying the plan in the hash, read by the bookmarklet. */
export function cartHandoffUrl(lines: CartLine[]): string {
  const compact = lines.map(l => [l.productId, l.quantity])
  return `${MATHEM}/se/cart/#matplan=${btoa(JSON.stringify(compact))}`
}

/** Instructions + plan for Claude (desktop app with Chrome control). */
export function claudeCartPrompt(lines: Array<CartLine & { label: string }>): string {
  return [
    'Lägg följande produkter i min Mathem-kundkorg (jag är inloggad på mathem.se i Chrome).',
    'Gör det med ett anrop från en mathem.se-flik:',
    "POST /api/v1/cart/items/ med body {\"items\":[{\"product_id\":…,\"quantity\":…}]} och header x-csrftoken = cookien csrftoken.",
    'quantity läggs till det som redan finns i korgen. Lägg inte en beställning.',
    '',
    JSON.stringify(lines.map(l => ({ product_id: l.productId, quantity: l.quantity, vara: l.label }))),
  ].join('\n')
}
