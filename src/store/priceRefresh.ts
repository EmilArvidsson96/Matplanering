/**
 * Keeps the prices on the shopping list current.
 *
 * refreshPrices asks every store again about the products on the rows. The
 * product index answers first, so nothing waits; the store calls then run in
 * priority order: rows the index has no answer for first, then the most
 * expensive row first. When a store's answer changes a product (price, offer),
 * the rows of the active week that use it get the new values.
 */
import type { IcaSnapshot, IcaSuggestion, MathemSnapshot, ShoppingItem } from '../types'
import { useWeekStore } from './weekStore'
import { useSettingsStore } from './settingsStore'
import { useIcaPrefetch } from './icaPrefetch'
import { getMathemProduct, onMathemUpdate } from '../api/mathem'
import { cachedWillys, searchWillys, onWillysUpdate } from '../api/willys'
import { onIcaUpdate } from '../api/ica'
import { fromIca } from '../api/shops'
import { rulesFor, ruleQueries } from '../utils/productRules'

type Priced = {
  include: boolean
  quantity: number
  product: { price: number } | null
  extras?: Array<{ product: { price: number }; quantity: number }>
}

/** What a row costs in a store (extra products included), or null when it isn't bought there. */
export function rowCost(s: Priced | undefined): number | null {
  if (!s?.include || !s.product || s.quantity <= 0 || !Number.isFinite(s.product.price)) return null
  return s.product.price * s.quantity
    + (s.extras ?? []).reduce((sum, x) => sum + (Number.isFinite(x.product.price) ? x.product.price * x.quantity : 0), 0)
}

/** A price as the stores write it: "25 kr", "24,95 kr" (so the rows add up to the totals). */
export function formatKr(n: number): string {
  if (!Number.isFinite(n)) return ''
  const r = Math.round(n * 100) / 100
  return `${r.toLocaleString('sv-SE', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })} kr`
}

/** What a row costs: the highest price any store has for it (0 before any store has one). */
export function itemCost(item: ShoppingItem): number {
  return Math.max(0, ...[item.mathem, item.ica, item.willys].map(s => rowCost(s) ?? 0))
}

const live = (i: ShoppingItem) => !i.isPurchased && !i.isExcluded && !i.deletedAt

/** The row's product and any extra products bought for it. */
function productIds<Id>(s: { product: { productId: Id } | null; extras?: Array<{ product: { productId: Id } }> }): Id[] {
  return [s.product?.productId, ...(s.extras ?? []).map(x => x.product.productId)].filter((id): id is Id => id != null)
}

/** Ask every store again about the products on these rows (see the top of the file). */
export function refreshPrices(items: ShoppingItem[], icaStore: string) {
  followIca(icaStore)
  const rules = useSettingsStore.getState().settings.shoppingRules
  const ica: Array<{ q: string; cost: number }> = []
  for (const item of items.filter(live)) {
    const cost = itemCost(item)
    if (item.mathem?.product) {
      for (const id of productIds(item.mathem)) void getMathemProduct(id, cost)
    }
    const w = item.willys
    if (w?.product) {
      // The searches the products came from (the job also searches with rule words).
      const qs = ruleQueries(w.query, rulesFor(item.name, item.category, rules))
      const asked = new Set(productIds(w).map(id => qs.find(q => cachedWillys(q)?.some(p => p.id === id)) ?? w.query))
      for (const q of asked) void searchWillys(q, 12, cost).catch(() => { /* the row keeps its price */ })
    }
    if (item.ica?.product && item.ica.store === icaStore) ica.push({ q: item.ica.query, cost })
  }
  if (ica.length) useIcaPrefetch.getState().want(icaStore, ica)
}

// ── New prices onto the rows ───────────────────────────────────────────────

type Fresh = { price: number; onSale: boolean; offer?: string }
type Snap = (MathemSnapshot | IcaSnapshot) & { offer?: string }

/** The snapshot with the store's new price, or the same object when nothing changed. */
function freshen<S extends Snap>(snap: S, changed: Map<string, Fresh>, withOffer: boolean): S {
  const fresh = changed.get(String(snap.productId))
  if (!fresh) return snap
  const offer = withOffer ? fresh.offer : undefined
  if (Object.is(snap.price, fresh.price) && snap.onSale === fresh.onSale && snap.offer === offer) return snap
  return withOffer
    ? { ...snap, price: fresh.price, onSale: fresh.onSale, offer }
    : { ...snap, price: fresh.price, onSale: fresh.onSale }
}

function patchRows(field: 'mathem' | 'willys' | 'ica', changed: Map<string, Fresh>, icaStore?: string) {
  const ws = useWeekStore.getState()
  const weekId = ws.activeWeekId
  const week = ws.weeks[weekId]
  if (!week) return
  const withOffer = field !== 'mathem'
  const patches: Record<string, Partial<ShoppingItem>> = {}
  for (const item of week.shoppingList) {
    const s = item[field] as { product: Snap | null; extras?: Array<{ product: Snap; quantity: number }> } | undefined
    if (!s?.product || !live(item)) continue
    if (field === 'ica' && (s as unknown as IcaSuggestion).store !== icaStore) continue
    const product = freshen(s.product, changed, withOffer)
    const extras = s.extras?.map(x => {
      const p = freshen(x.product, changed, withOffer)
      return p === x.product ? x : { ...x, product: p }
    })
    if (product === s.product && (extras ?? []).every((x, i) => x === s.extras![i])) continue
    patches[item.id] = { [field]: { ...s, product, ...(extras ? { extras } : {}) } }
  }
  if (Object.keys(patches).length) ws.patchShoppingItems(weekId, patches)
}

onMathemUpdate(list => patchRows('mathem', new Map(list.map(p => [String(p.id), p]))))
onWillysUpdate(list => patchRows('willys', new Map(list.map(p => [p.id, p]))))

const followed = new Set<string>()
/** ICA prices are per store, so follow the stores the list is priced in. */
export function followIca(store: string) {
  if (followed.has(store)) return
  followed.add(store)
  onIcaUpdate(store, list => patchRows('ica', new Map(list.map(p => [p.id, fromIca(store, p)])), store))
}
