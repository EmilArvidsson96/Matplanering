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

type Priced = { include: boolean; quantity: number; product: { price: number } | null }

/** What a row costs in a store, or null when it isn't bought there. */
export function rowCost(s: Priced | undefined): number | null {
  if (!s?.include || !s.product || s.quantity <= 0 || !Number.isFinite(s.product.price)) return null
  return s.product.price * s.quantity
}

/** What a row costs: the highest price any store has for it (0 before any store has one). */
export function itemCost(item: ShoppingItem): number {
  return Math.max(0, ...[item.mathem, item.ica, item.willys].map(s => rowCost(s) ?? 0))
}

const live = (i: ShoppingItem) => !i.isPurchased && !i.isExcluded && !i.deletedAt

/** Ask every store again about the products on these rows (see the top of the file). */
export function refreshPrices(items: ShoppingItem[], icaStore: string) {
  followIca(icaStore)
  const rules = useSettingsStore.getState().settings.shoppingRules
  const ica: Array<{ q: string; cost: number }> = []
  for (const item of items.filter(live)) {
    const cost = itemCost(item)
    const m = item.mathem?.product
    if (m) void getMathemProduct(m.productId, cost)
    const w = item.willys
    if (w?.product) {
      // The search the product came from (the job also searches with rule words).
      const id = w.product.productId
      const q = ruleQueries(w.query, rulesFor(item.name, item.category, rules)).find(q => cachedWillys(q)?.some(p => p.id === id)) ?? w.query
      void searchWillys(q, 12, cost).catch(() => { /* the row keeps its price */ })
    }
    if (item.ica?.product && item.ica.store === icaStore) ica.push({ q: item.ica.query, cost })
  }
  if (ica.length) useIcaPrefetch.getState().want(icaStore, ica)
}

// ── New prices onto the rows ───────────────────────────────────────────────

type Fresh = { price: number; onSale: boolean; offer?: string }

function patchRows(field: 'mathem' | 'willys' | 'ica', changed: Map<string, Fresh>, icaStore?: string) {
  const ws = useWeekStore.getState()
  const weekId = ws.activeWeekId
  const week = ws.weeks[weekId]
  if (!week) return
  const patches: Record<string, Partial<ShoppingItem>> = {}
  for (const item of week.shoppingList) {
    const s = item[field]
    const p = s?.product
    if (!s || !p || !live(item)) continue
    if (field === 'ica' && (s as IcaSuggestion).store !== icaStore) continue
    const fresh = changed.get(String(p.productId))
    if (!fresh) continue
    const offer = field === 'mathem' ? undefined : fresh.offer
    const old = p as IcaSnapshot
    if (Object.is(old.price, fresh.price) && old.onSale === fresh.onSale && old.offer === offer) continue
    const product = field === 'mathem'
      ? { ...(p as MathemSnapshot), price: fresh.price, onSale: fresh.onSale }
      : { ...old, price: fresh.price, onSale: fresh.onSale, offer }
    patches[item.id] = { [field]: { ...s, product } }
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
