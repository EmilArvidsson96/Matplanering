/**
 * Background job that finds an ICA Handla product for each shopping row and
 * saves the suggestion on the row (week.shoppingList[].ica), like the Mathem
 * job does for Mathem. Together they let the shopping page compare stores.
 *
 * Prices come from the slow background fetch in icaPrefetch (ICA's firewall
 * wants few calls), so rows are matched as their search answers arrive.
 * Matching itself makes no calls to ICA: it reads the product index, so rows
 * ICA has answered before (however long ago) are matched at once, and the
 * background fetch refreshes them afterwards, the most expensive row first.
 */
import { create } from 'zustand'
import { v4 as uuid } from 'uuid'
import { useWeekStore, keepExtras } from './weekStore'
import { useSettingsStore } from './settingsStore'
import { useIcaPrefetch, icaGaveUp } from './icaPrefetch'
import type { AiDecision, IcaSnapshot, IcaSuggestion, ProductPreference, ShoppingItem } from '../types'
import { cachedIca } from '../api/ica'
import { fromIca, type StoreProduct } from '../api/shops'
import { matchProductsWithAi, matchRulesSignature } from '../api/anthropic'
import { ingredientKey, searchQuery, isNotAProduct, findPreference, wanted } from '../utils/productMatch'
import { rulesFor, passesRules, rankCandidates, ruleMiss, type AppliedRules } from '../utils/productRules'
import { lookupByKey } from '../utils/stock'
import { packsFor } from './mathemStore'
import { loadAiMemory, recallMatch, rememberMatch, rememberedPacks, decisionOf } from './aiMemory'
import { recordAiUsage } from './aiUsage'
import { itemCost, followIca } from './priceRefresh'

interface IcaJob {
  running: boolean
  weekId: string | null
  store: string | null
  /** Rows still waiting for a product. */
  pending: Set<string>
  total: number
  error: string | null
  /** Find products for rows without an ICA suggestion for this store (or all rows with refresh). */
  start: (weekId: string, store: string, items: ShoppingItem[], opts?: { refresh?: boolean; retry?: boolean }) => void
}

const AI_CHUNK = 15
/** Rows tried this session, so a row ICA has no answer for isn't retried in a loop. */
const tried = new Set<string>()

export function icaSnapshot(p: StoreProduct): IcaSnapshot {
  return { productId: p.id, name: p.name, packSize: p.packSize, imageUrl: p.imageUrl, price: p.price, onSale: p.onSale, offer: p.offer, url: p.url }
}

/** Rows that need an ICA suggestion for this store. */
export function needsIca(i: ShoppingItem, store: string): boolean {
  return !i.isPurchased && !i.isExcluded && !i.deletedAt && (!i.ica || i.ica.store !== store)
}

/** Remember the household's ICA choice for this ingredient. */
export function learnIcaChoice(itemName: string, p: IcaSnapshot, countIt: boolean) {
  const { settings, setProductPreferences } = useSettingsStore.getState()
  const key = ingredientKey(itemName)
  const prev = settings.icaProductPreferences?.[key]
  const same = prev?.productId === p.productId
  const pref: ProductPreference = {
    store: 'ica',
    productId: p.productId,
    name: p.name,
    packSize: p.packSize,
    chosenAt: new Date().toISOString().slice(0, 10),
    timesChosen: same ? prev.timesChosen + (countIt ? 1 : 0) : 1,
  }
  setProductPreferences({ [key]: pref }, 'ica')
}

/** Indexed ICA products for a query, in this store's shape. */
export function icaCandidates(store: string, query: string): StoreProduct[] | undefined {
  return cachedIca(store, query)?.filter(p => p.available).map(p => fromIca(store, p))
}

export const useIcaJob = create<IcaJob>((set, get) => ({
  running: false,
  weekId: null,
  store: null,
  pending: new Set(),
  total: 0,
  error: null,

  start: (weekId, store, allItems, opts) => {
    if (get().running) return
    const items = allItems.filter(i => opts?.refresh
      ? !i.isPurchased && !i.isExcluded && !i.deletedAt
      : needsIca(i, store) && (opts?.retry || !tried.has(`${store}|${i.id}`)))
    if (items.length === 0) return
    // Asked to try again: queries ICA failed on (or a stop after repeated "wait") are asked once more.
    if (opts?.retry || opts?.refresh) useIcaPrefetch.getState().retry(store)
    for (const i of items) tried.add(`${store}|${i.id}`)
    set({ running: true, weekId, store, pending: new Set(items.map(i => i.id)), total: items.length, error: null })
    const stats = { saved: 0 }
    run(weekId, store, items, !!opts?.refresh, stats).finally(() => {
      if (stats.saved) recordAiUsage({ feature: 'match', store: 'ica', saved: true, items: stats.saved })
      set({ running: false, pending: new Set() })
    })
  },
}))

/** Resolves on the next change in the background ICA fetch. */
function nextPrefetchChange(): Promise<void> {
  return new Promise(resolve => {
    const unsub = useIcaPrefetch.subscribe(() => { unsub(); resolve() })
  })
}

/**
 * Per row, cheapest first: not a product → earlier ICA choice that follows
 * the rules → the AI's earlier choice (unless refresh) → AI for new
 * ingredients (if there is a key) → best hit by the rules.
 */
async function run(weekId: string, store: string, items: ShoppingItem[], refresh: boolean, stats: { saved: number }) {
  await loadAiMemory()
  const { settings } = useSettingsStore.getState()
  const hasAi = !!settings.anthropicApiKey?.trim()
  const matchedAt = new Date().toISOString()
  const rulesSig = matchRulesSignature(settings)
  followIca(store)

  const save = (patches: Record<string, IcaSuggestion>) => {
    useWeekStore.getState().patchShoppingItems(
      weekId,
      Object.fromEntries(Object.entries(patches).map(([id, ica]) => [id, { ica: keepExtras(weekId, id, 'ica', ica) }])),
    )
    useIcaJob.setState(s => {
      const pending = new Set(s.pending)
      for (const id of Object.keys(patches)) pending.delete(id)
      return { pending }
    })
  }
  const skip = (item: ShoppingItem, query: string, note: string) =>
    save({ [item.id]: { product: null, quantity: 0, include: false, query, note, matchedAt, store } })

  type Entry = { item: ShoppingItem; query: string; candidates: StoreProduct[]; current?: StoreProduct; rules: AppliedRules; fixed?: number; stock: boolean }
  const qty = (e: Entry, p: StoreProduct, fallback = 1) => e.stock ? 1 : e.fixed ?? packsFor(e.item, p.packSize, fallback)
  const pick = (e: Entry, p: StoreProduct, source: IcaSuggestion['source'], extra: Partial<IcaSuggestion> = {}, aiQty?: number): IcaSuggestion => ({
    product: icaSnapshot(p), quantity: qty(e, p, aiQty ?? 1), include: true, source, query: e.query, matchedAt, store,
    ...(e.stock ? { note: 'Förrådsvara' } : {}), ...extra,
  })
  const local = (e: Entry) => {
    const best = e.current && passesRules(e.current, e.rules) ? e.current : rankCandidates(e.candidates, e.rules)[0]
    save({ [e.item.id]: pick(e, best, best.id === e.current?.id ? 'preference' : 'search', e.stock ? {} : { note: ruleMiss(best, e.rules) }) })
  }
  /** The row's suggestion from an AI decision (new or saved): a product, or skip when none. */
  const decided = (e: Entry, top: StoreProduct[], product: StoreProduct | undefined, reason: string | undefined, aiQty: number, ai?: AiDecision): IcaSuggestion => {
    if (!product) return { ...pick(e, e.current ?? top[0], 'ai', {}, 1), include: false, note: reason || 'AI föreslår att hoppa över', ...(ai ? { ai } : {}) }
    const kept = e.current?.id === product.id
    return pick(e, product, kept ? 'preference' : 'ai', {
      note: kept ? undefined : e.current ? `Bytt från ${e.current.name}: ${reason ?? 'följer reglerna'}` : reason,
      ...(ai && !kept ? { ai } : {}),
    }, aiQty)
  }
  /** Reuse the AI's earlier choice for this ingredient if it still holds (see aiMemory.ts). */
  const recall = (e: Entry): boolean => {
    if (refresh) return false
    const m = recallMatch('ica', e.item, rulesSig, wanted(e.item))
    if (!m) return false
    const top = rankCandidates(e.candidates, e.rules).slice(0, 8)
    const product = m.productId == null ? undefined
      : e.candidates.find(c => c.id === String(m.productId)) ?? e.candidates.find(c => c.name === m.name)
    if (m.productId != null && !product) return false
    // A skip, or a pick that breaks a rule, holds only while no new candidate has turned up that could do better.
    const unseen = (c: StoreProduct) => !m.seen?.includes(c.id)
    if (!product && top.some(unseen)) return false
    if (product && !passesRules(product, e.rules) && top.some(c => passesRules(c, e.rules) && unseen(c))) return false
    // A row the household asked for is never skipped; like after a new AI answer, rank it locally.
    if (!product && wanted(e.item)) local(e)
    else save({ [e.item.id]: decided(e, top, product, m.reason, rememberedPacks(m, e.item.amount, e.item.unit), decisionOf(m, product?.id ?? null)) })
    stats.saved++
    return true
  }

  const forAi: Entry[] = []
  const flushAi = async () => {
    const batch = forAi.splice(0)
    for (let i = 0; i < batch.length; i += AI_CHUNK) {
      const chunk = batch.slice(i, i + AI_CHUNK)
      try {
        // The AI sees each row's candidates numbered 1…n; map its answer back to product ids.
        const top = new Map(chunk.map(e => [e.item.id, rankCandidates(e.candidates, e.rules).slice(0, 8)]))
        const matches = await matchProductsWithAi(chunk.map(e => {
          const list = top.get(e.item.id)!
          const cur = e.current ? list.findIndex(c => c.id === e.current!.id) + 1 : 0
          return {
            itemId: e.item.id, name: e.item.name, details: e.item.details, amount: e.item.amount, unit: e.item.unit, wanted: wanted(e.item) || undefined,
            current: cur || undefined,
            candidates: list.map((c, n) => ({ id: n + 1, name: c.name, packSize: c.packSize, price: c.price, onSale: c.onSale, offer: c.offer, tags: c.tags })),
          }
        }), useSettingsStore.getState().settings, 'ica')
        const byId = new Map(matches.map(m => [m.itemId, m]))
        const patches: Record<string, IcaSuggestion> = {}
        for (const e of chunk) {
          const m = byId.get(e.item.id)
          if (!m) { local(e); continue }
          const list = top.get(e.item.id)!
          const product = m.productId != null ? list[m.productId - 1] : undefined
          const ai: AiDecision = { id: uuid(), model: m.model ?? '', productId: product?.id ?? null }
          if (!product && wanted(e.item)) local(e)
          else patches[e.item.id] = decided(e, list, product, m.reason, m.quantity, ai)
          rememberMatch('ica', e.item, wanted(e.item), {
            productId: product?.id ?? null, name: product?.name, packSize: product?.packSize,
            quantity: product ? m.quantity : 0, amount: e.item.amount, unit: e.item.unit, reason: m.reason,
            seen: !product || !passesRules(product, e.rules) ? list.map(c => c.id) : undefined,
            id: ai.id, model: ai.model, rules: rulesSig, at: new Date().toISOString(),
          })
        }
        save(patches)
      } catch (err) {
        useIcaJob.setState({ error: `AI-matchningen för ICA misslyckades (${err instanceof Error ? err.message : String(err)}). Valde efter reglerna i stället.` })
        chunk.forEach(local)
      }
    }
  }

  const resolve = (item: ShoppingItem, query: string, candidates: StoreProduct[]) => {
    if (candidates.length === 0) return skip(item, query, 'Finns inte hos ICA')
    const s = useSettingsStore.getState().settings
    const rules = rulesFor(item.name, item.category, s.shoppingRules)
    const pref = findPreference(item.name, s.icaProductPreferences, false)
    const current = pref ? candidates.find(c => c.id === String(pref.productId)) ?? candidates.find(c => c.name === pref.name) : undefined
    const entry: Entry = {
      item, query, candidates, current, rules,
      fixed: findPreference(item.name, s.productPreferences)?.fixedQuantity,
      stock: !!lookupByKey(item.name, s.stockItems)?.[1],
    }
    if (current && passesRules(current, rules)) return local(entry)
    if (recall(entry)) return
    if (hasAi) forAi.push(entry)
    else local(entry)
  }

  // Not-a-product rows first, then the rest as ICA's answers arrive. Every row
  // is asked for: unindexed ones are fetched, indexed ones refreshed.
  const want = (rows: ShoppingItem[]) => rows.map(i => ({ q: searchQuery(i.name), cost: itemCost(i) }))
  let waiting = items.filter(item => {
    const query = searchQuery(item.name)
    if (isNotAProduct(item.name, item.amount, item.unit)) { skip(item, query, 'Inte en vara'); return false }
    return true
  })
  useIcaPrefetch.getState().want(store, want(waiting))

  /** Rows whose search ICA kept failing on: they stop waiting, without a product (the page offers to try again). */
  const giveUp = (rows: ShoppingItem[]) => useIcaJob.setState(s => {
    const pending = new Set(s.pending)
    for (const r of rows) pending.delete(r.id)
    return { pending }
  })

  while (waiting.length) {
    const ready = waiting.filter(i => icaCandidates(store, searchQuery(i.name)))
    const failed = waiting.filter(i => !ready.includes(i) && icaGaveUp(store, searchQuery(i.name)))
    if (failed.length) giveUp(failed)
    waiting = waiting.filter(i => !ready.includes(i) && !failed.includes(i))
    for (const item of ready) {
      const query = searchQuery(item.name)
      resolve(item, query, icaCandidates(store, query)!)
    }
    if (forAi.length && (forAi.length >= AI_CHUNK || !waiting.length)) await flushAi()
    if (!waiting.length) break
    if (useIcaJob.getState().store !== store) return
    const p = useIcaPrefetch.getState()
    if (p.store !== store || (!p.running && p.queue.length === 0)) {
      // The background fetch isn't working on these (another store, or it stopped): ask again.
      p.want(store, want(waiting))
      // Not started (ICA asked us to stop for a while): the rows stay without a product.
      if (!useIcaPrefetch.getState().running) break
    }
    await nextPrefetchChange()
  }
  if (forAi.length) await flushAi()
  // Rows ICA never answered keep no suggestion; the page offers to try again.
}
