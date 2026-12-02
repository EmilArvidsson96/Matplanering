/**
 * Cross-store matching: when the household picks a product in one store, find
 * the same product (or the closest one) in the other stores, by name, brand,
 * pack size and labels like eko/laktosfri. Used two ways:
 *  - automatically after a manual choice, without touching rows where the
 *    other store already has the household's own choice or earlier choice;
 *  - from the "Matcha i …" buttons, which overwrite (the user asked for it).
 */
import type { IcaSuggestion, MathemSuggestion, ShopId, ShoppingItem, WillysSuggestion } from '../types'
import { useWeekStore } from './weekStore'
import { useSettingsStore } from './settingsStore'
import { searchMathem, type MathemProduct } from '../api/mathem'
import { searchWillys, cachedWillys } from '../api/willys'
import { searchIca, DEFAULT_ICA_STORE } from '../api/ica'
import { fromIca, shortIcaName, type StoreProduct } from '../api/shops'
import { icaCandidates, icaSnapshot, learnIcaChoice } from './icaJob'
import { willysSnapshot, learnWillysChoice } from './willysJob'
import { snapshot as mathemSnapshot, learnChoice, packsFor } from './mathemStore'
import { parsePack, searchQuery } from '../utils/productMatch'

/** The source product: what's needed from a Mathem, ICA or Willys snapshot. */
export interface MatchSource { name: string; packSize: string }

type Candidate = Pick<StoreProduct, 'name' | 'packSize' | 'tags'>

// Store brands: they never match across chains, so they say nothing about the product.
const BRANDS = '(?<![a-zåäö])(ica|basic|selection|i love eco|garant|eldorado|änglamark|coop|x-tra|mathem|willys|hemköp|favorit|eget märke)(?![a-zåäö])'
const STORE_BRANDS = new RegExp(BRANDS, 'g')
const IS_STORE_BRAND = new RegExp(BRANDS)
const STOP = new Set(['och', 'med', 'utan', 'för', 'ca', 'st', 'g', 'kg', 'l', 'dl', 'cl', 'ml', 'pack', 'förp', 'sverige', 'svensk', 'ursprung'])

/** Willys writes the brand last, after a comma ("Fint Salt med Jod, Jozo"). */
function splitBrand(name: string): { product: string; brand: string | null } {
  const i = name.lastIndexOf(', ')
  return i > 0 ? { product: name.slice(0, i), brand: name.slice(i + 2).toLowerCase().trim() } : { product: name, brand: null }
}

function words(name: string): string[] {
  return splitBrand(name).product.toLowerCase()
    .replace(STORE_BRANDS, ' ')
    .replace(/[\d.,%]+\s*(kg|g|l|dl|cl|ml|st|p)?\b/g, ' ')
    .split(/[^a-zåäöéü]+/)
    .filter(w => w.length >= 2 && !STOP.has(w))
}

/** A search for the product's own words (no store brand, no sizes). */
export function productQuery(name: string): string {
  return words(name).slice(0, 4).join(' ')
}

// Same word, a longer form of it, or a compound ending in it ("hushållssalt" ~ "salt").
const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4
  && (a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a)))

/** Share of the words both names have (Dice), 0–1. */
function nameSimilarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const hits = a.filter(w => b.some(x => same(w, x))).length
  const back = b.filter(w => a.some(x => same(w, x))).length
  return (hits + back) / (a.length + b.length)
}

const FLAGS: Array<[string, RegExp]> = [
  ['eko', /\beko\b|ekologisk|krav|organic/i],
  ['laktosfri', /laktosfri|lactose.?free/i],
  ['fryst', /\bfryst|frysta|djupfryst/i],
  ['light', /\blight\b|\blätt\b|0[,.]5\s*%|mager/i],
  ['konserv', /krossade|passerade|konserv|på burk|i burk|tetra/i],
  ['färdig', /färdigrätt|färdigmat|mikro/i],
]

/** How well a candidate matches the source product, 0–1 (higher is better). */
export function matchScore(src: MatchSource, c: Candidate): { score: number; name: number } {
  const sw = words(src.name), cw = words(c.name)
  const name = nameSimilarity(sw, cw)
  let score = 0.65 * name
  // Same brand: Willys' "…, Brand", else the first word (Mathem: "Arla Mellanmjölk").
  const brand = (n: string) => splitBrand(n).brand ?? n.toLowerCase().replace(STORE_BRANDS, '').trim().split(/\s+/)[0]
  const sb = brand(src.name)
  if (sb && sb.length >= 3 && !IS_STORE_BRAND.test(sb) && c.name.toLowerCase().includes(sb)) score += 0.1
  // Pack size: same kind and close in size.
  const a = parsePack(src.packSize || src.name), b = parsePack(c.packSize || c.name)
  if (a && b && a.kind === b.kind && a.qty > 0 && b.qty > 0) {
    score += 0.25 * Math.max(0, 1 - Math.abs(Math.log(b.qty / a.qty)) / Math.log(3))
  }
  const srcText = `${src.name} ${src.packSize}`
  const cText = `${c.name} ${c.packSize} ${c.tags.join(' ')}`
  // Eko vs not, fresh vs canned …: a different product, however similar the name.
  for (const [, re] of FLAGS) if (re.test(srcText) !== re.test(cText)) return { score: 0, name }
  return { score, name }
}

/** The best match, or null when nothing is close enough to call it the same product. */
export function bestMatch<T extends Candidate>(src: MatchSource, list: T[]): T | null {
  let best: T | null = null
  let top = 0
  for (const c of list) {
    const m = matchScore(src, c)
    if (m.name >= 0.34 && m.score >= 0.35 && m.score > top) { best = c; top = m.score }
  }
  return best
}

/** Packs of the target that hold about what the source packs did. */
function equivalentQty(src: MatchSource, srcQty: number, target: string, item: ShoppingItem): number {
  const a = parsePack(src.packSize || src.name), b = parsePack(target)
  if (a && b && a.kind === b.kind && b.qty > 0) return Math.max(1, Math.ceil((srcQty * a.qty) / b.qty - 0.1))
  return packsFor(item, target, srcQty)
}

const STORE_LABEL: Record<ShopId, string> = { ica: 'ICA', willys: 'Willys', mathem: 'Mathem' }

export function currentIcaStore(): { id: string; name: string } {
  return useSettingsStore.getState().settings.icaStore ?? DEFAULT_ICA_STORE
}

function targetOf(item: ShoppingItem, shop: ShopId): MathemSuggestion | IcaSuggestion | WillysSuggestion | undefined {
  if (shop === 'ica') return item.ica?.store === currentIcaStore().id ? item.ica : undefined
  return shop === 'willys' ? item.willys : item.mathem
}

/** Candidates in one store: search for the product's words and the row's own search. */
async function candidatesIn(shop: ShopId, queries: string[], live: boolean): Promise<Array<StoreProduct | MathemProduct>> {
  const qs = [...new Set(queries.map(q => q.trim()).filter(Boolean))]
  const lists = await Promise.all(qs.map(async q => {
    try {
      if (shop === 'mathem') return await searchMathem(q, 12)
      if (shop === 'willys') return cachedWillys(q) ?? await searchWillys(q, 12)
      const store = currentIcaStore().id
      // ICA wants few calls: the automatic match only reads cached answers.
      const cached = icaCandidates(store, q)
      if (cached || !live) return cached ?? []
      return (await searchIca(store, q, 12)).map(p => fromIca(store, p))
    } catch {
      return []
    }
  }))
  const seen = new Set<string>()
  return lists.flat().filter(p => !seen.has(String(p.id)) && !!seen.add(String(p.id)))
}

export type MatchResult = { shop: ShopId; status: 'matched' | 'kept' | 'none'; name?: string }

/**
 * Match one row's product into the other stores. `force` overwrites whatever
 * the other store has (an explicit "Matcha" tap, which is also learned);
 * without it the household's own and earlier choices are kept.
 */
export async function matchAcross(opts: {
  weekId: string
  item: ShoppingItem
  from: ShopId
  product: MatchSource
  quantity: number
  force?: boolean
  only?: ShopId
}): Promise<MatchResult[]> {
  const { weekId, item, from, product, quantity, force } = opts
  const targets = (['ica', 'willys', 'mathem'] as ShopId[]).filter(s => s !== from && (!opts.only || s === opts.only))
  const fromLabel = from === 'ica' ? shortIcaName(currentIcaStore().name) : STORE_LABEL[from]
  const matchedAt = new Date().toISOString()

  return Promise.all(targets.map(async (shop): Promise<MatchResult> => {
    const existing = targetOf(item, shop)
    if (!force && (existing?.source === 'manual' || existing?.source === 'preference')) return { shop, status: 'kept' }
    const query = existing?.query ?? searchQuery(item.name)
    const list = await candidatesIn(shop, [productQuery(product.name), query], !!force)
    const hit = bestMatch(product, list.map(p => ({ ...p, tags: p.tags ?? [] })))
    if (!hit) return { shop, status: 'none' }

    // Read the row again: the user may have changed it while we searched.
    const fresh = useWeekStore.getState().weeks[weekId]?.shoppingList.find(i => i.id === item.id)
    if (!fresh || fresh.deletedAt) return { shop, status: 'none' }
    const now = targetOf(fresh, shop)
    if (!force && (now?.source === 'manual' || now?.source === 'preference')) return { shop, status: 'kept' }

    const qty = equivalentQty(product, quantity, hit.packSize, fresh)
    const base = { quantity: qty, include: true, source: 'match' as const, query, note: `Matchad mot ${fromLabel}`, matchedAt }
    let patch: Partial<ShoppingItem>
    if (shop === 'mathem') {
      const snap = mathemSnapshot(hit as MathemProduct)
      if (force) learnChoice(fresh.name, snap, false)
      patch = { mathem: { ...base, product: snap, extras: fresh.mathem?.extras } }
    } else if (shop === 'ica') {
      const snap = icaSnapshot(hit as StoreProduct)
      if (force) learnIcaChoice(fresh.name, snap, false)
      patch = { ica: { ...base, product: snap, store: currentIcaStore().id, extras: now === fresh.ica ? fresh.ica?.extras : undefined } }
    } else {
      const snap = willysSnapshot(hit as StoreProduct)
      if (force) learnWillysChoice(fresh.name, snap, false)
      patch = { willys: { ...base, product: snap, extras: fresh.willys?.extras } }
    }
    useWeekStore.getState().patchShoppingItems(weekId, { [item.id]: patch })
    return { shop, status: 'matched', name: hit.name }
  }))
}

/** "Matcha övriga butiker": every row whose product in `from` the household chose. */
export async function matchAllAcross(weekId: string, items: ShoppingItem[], from: ShopId): Promise<number> {
  let n = 0
  const rows = items.filter(i => !i.isPurchased && !i.isExcluded && !i.deletedAt)
  for (const item of rows) {
    const s = targetOf(item, from)
    if (!s?.product || !s.include || (s.source !== 'manual' && s.source !== 'preference')) continue
    const res = await matchAcross({ weekId, item, from, product: s.product, quantity: s.quantity })
    n += res.filter(r => r.status === 'matched').length
  }
  return n
}

export const shopLabel = (shop: ShopId) => shop === 'ica' ? shortIcaName(currentIcaStore().name) : STORE_LABEL[shop]
