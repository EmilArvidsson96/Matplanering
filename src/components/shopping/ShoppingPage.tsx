import { useState, useMemo, useRef, useEffect } from 'react'
import { RefreshCw, Sparkles, CheckCheck, ShoppingCart, Plus, Check, Home, X } from 'lucide-react'
import { v4 as uuid } from 'uuid'
import { useWeekStore, activeWeek } from '../../store/weekStore'
import { useLibraryStore } from '../../store/libraryStore'
import { useSettingsStore } from '../../store/settingsStore'
import type { ShoppingItem, ShoppingCategory } from '../../types'
import { mergeExactDuplicates, computeMergeSuggestions, computeMergedAmount, mergedExtras } from '../../utils/ingredientMerge'
import type { MergeSuggestion } from '../../utils/ingredientMerge'
import { cleanupShoppingList } from '../../api/anthropic'
import { componentCookPortions, isExtraMeal, formatWeekParts } from '../../utils/weekUtils'
import type { AiCleanupResult } from '../../api/anthropic'
import { DEFAULT_ICA_STORE } from '../../api/ica'
import type { ShopId } from '../../types'
import { CATEGORY_LABELS, CATEGORY_ORDER, categoryFor, subFor } from '../../data/categories'
import StoreCompare, { compareStores, suggestionOf, shopName, rowCost, kr, SHOPS } from './StoreCompare'
import IcaListSection from './IcaListSection'
import MathemSuggestionLine, { MathemRowEditor } from './MathemSuggestionLine'
import StoreSuggestionLine, { StoreRowEditor, ICA_ADAPTER, WILLYS_ADAPTER } from './StoreSuggestionLine'
import { useIcaJob, needsIca } from '../../store/icaJob'
import { useWillysJob, needsWillys } from '../../store/willysJob'
import AtHomeSection from './AtHomeSection'
import { AnimatedDiv } from '../common/Animated'
import RemovedSection from './RemovedSection'
import { useMathemJob, packsFor } from '../../store/mathemStore'
import { refreshPrices } from '../../store/priceRefresh'
import { ingredientKey, shoppingName, listKey, detailsFor, mergeDetails } from '../../utils/productMatch'
import { guessAtHome, stockLevel, usageFraction } from '../../utils/stock'
import { markAtHome, removeItem, recordStockUsage, unskipPatch } from '../../store/shoppingActions'
import { wanted } from '../../utils/productMatch'
import { batch } from '../../store/undoStore'
import { useMinWidth } from '../../hooks/useDevice'
import { feesOf, feeBreakdown } from '../../utils/storeFees'

const UNIT_OPTIONS = ['st', 'förp', 'g', 'kg', 'ml', 'dl', 'l', 'msk', 'tsk', 'krm', 'burk', 'paket']

/** Step size for the −/+ buttons, based on unit and current amount. */
function amountStep(unit: string, current: number): number {
  const u = unit.trim().toLowerCase()
  if (u === 'g' || u === 'ml') return current >= 500 ? 100 : 50
  if (u === 'kg' || u === 'l') return 0.5
  return 1
}

/** Empty or plain numeric amounts get a −/+ stepper; free text ("en näve") does not. */
function isSteppable(amount: string): boolean {
  const t = amount.trim()
  return !t || /^\d+([.,]\d+)?$/.test(t)
}

function formatAmount(n: number): string {
  return (Math.round(n * 10) / 10).toString()
}

export default function ShoppingPage() {
  const store         = useWeekStore()
  const week          = activeWeek(store)
  const { dishes }    = useLibraryStore()
  const { settings, setCategoryOverride, update: updateSettings } = useSettingsStore()
  const icaStore = settings.icaStore ?? DEFAULT_ICA_STORE
  const [newItem, setNewItem] = useState('')
  const [newCat, setNewCat]   = useState<ShoppingCategory>('övrigt')
  const [newCatTouched, setNewCatTouched] = useState(false)
  const [newAmount, setNewAmount] = useState('')
  const [newUnit, setNewUnit]     = useState('st')
  /** A typed row that's already on the list: waiting for "slå ihop" or "lägg till separat". */
  const [pendingAdd, setPendingAdd] = useState<{ text: string; existingId: string } | null>(null)
  const [showPurchased, setShowPurchased] = useState(false)
  const [aiResult, setAiResult]   = useState<AiCleanupResult | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError]     = useState<string | null>(null)
  const mathemJob = useMathemJob()
  const icaJob = useIcaJob()
  const willysJob = useWillysJob()
  const wide = useMinWidth(1180)
  const [editingId, setEditingId] = useState<string | null>(null)
  const asideRef = useRef<HTMLElement>(null)
  // A new row picked: show its product picker from the top.
  useEffect(() => { if (editingId) asideRef.current?.scrollTo({ top: 0, behavior: 'smooth' }) }, [editingId])

  const allItems = week.shoppingList
  /** Everything that's not deleted (deleted rows only show under Borttagna). */
  const items = useMemo(() => allItems.filter(i => !i.deletedAt), [allItems])
  const dismissed = week.dismissedMergePairs ?? []

  function rebuildAutoItems() {
    const raw: ShoppingItem[] = []
    const pantry = new Set(settings.pantryItems.map(p => p.toLowerCase()))
    const pantrySkipped = new Map<string, ShoppingItem>()

    for (const meal of week.meals) {
      if (meal.isRemainder && !isExtraMeal(meal)) continue

      for (const comp of meal.components) {
        if (!comp.dishId) continue
        const dish = dishes.find(d => d.id === comp.dishId)
        if (!dish || dish.ingredients.length === 0) continue

        // Includes extra portions for the freezer and baking batches
        const effectivePortions = componentCookPortions(comp, meal)

        for (const ing of dish.ingredients) {
          // The list holds the ingredient in its simplest form ("färsk hackad koriander" → "koriander"),
          // which is also what the stores are searched for.
          const name = shoppingName(ing.name)
          if (pantry.has(ing.name.toLowerCase()) || pantry.has(name.toLowerCase())) {
            // Shown under Borttagna ("Alltid hemma") so it can be brought back for one week.
            if (!pantrySkipped.has(name.toLowerCase())) pantrySkipped.set(name.toLowerCase(), {
              id: uuid(), name, details: mergeDetails(name, [ing.name]), amount: '', unit: '', category: ing.category, isAutoAdded: true,
              dishIds: [comp.dishId], isPurchased: false, isExcluded: true, excludedReason: 'pantry',
            })
            continue
          }
          const scale = effectivePortions / (ing.portionsBase || 1)
          raw.push({
            id: uuid(),
            name,
            details: mergeDetails(name, [ing.name]),
            amount: (ing.amount * scale).toFixed(1).replace(/\.0$/, ''),
            unit: ing.unit,
            category: categoryFor(name, ing.category, settings.categoryOverrides),
            isAutoAdded: true,
            dishIds: [comp.dishId],
            isPurchased: false,
            isExcluded: false,
          })
        }
      }
    }

    // Keep answers and store suggestions for ingredients that are still on the list
    // (rows saved before names were simplified match through their simple form).
    const previous = new Map(
      items.filter(i => i.isAutoAdded && i.excludedReason !== 'pantry').map(i => [listKey(i.name), i]),
    )
    const matched = new Set<ShoppingItem>()
    const rebuilt: ShoppingItem[] = mergeExactDuplicates(raw, settings.unitConversions).map(item => {
      const prev = previous.get(listKey(item.name))
      if (!prev) return item
      matched.add(prev)
      const m = prev.mathem
      const ica = prev.ica
      const w = prev.willys
      return {
        ...item,
        isPurchased: prev.isPurchased,
        isExcluded: prev.isExcluded, excludedReason: prev.excludedReason, excludedAt: prev.excludedAt,
        homeAnswer: prev.homeAnswer,
        // What was added by hand to this row (merged in earlier) stays with it.
        ...(prev.manual ? { manual: true, details: mergeDetails(item.name, item.details, prev.details) } : {}),
        mathem: m?.product ? { ...m, quantity: m.note === 'Förrådsvara' ? m.quantity : packsFor(item, m.product.packSize, m.quantity) } : m,
        ica: ica?.product ? { ...ica, quantity: ica.note === 'Förrådsvara' ? ica.quantity : packsFor(item, ica.product.packSize, ica.quantity) } : ica,
        willys: w?.product ? { ...w, quantity: w.note === 'Förrådsvara' ? w.quantity : packsFor(item, w.product.packSize, w.quantity) } : w,
      }
    })

    // A row that was also wanted by hand stays when no recipe needs it any more.
    for (const prev of previous.values()) {
      if (!prev.manual || matched.has(prev)) continue
      rebuilt.push({ ...prev, amount: '', unit: '', isAutoAdded: false, manual: undefined, dishIds: [] })
    }

    // Stock items marked as out go on the list even when no recipe needs them.
    const keys = new Set(rebuilt.map(i => ingredientKey(i.name)))
    const manualKeys = new Set(items.filter(i => !i.isAutoAdded).map(i => ingredientKey(i.name)))
    for (const [key, st] of Object.entries(settings.stockItems ?? {})) {
      if (stockLevel(st).state === 'out' && !keys.has(key) && !manualKeys.has(key)) {
        rebuilt.push({
          id: uuid(), name: st.name, amount: '', unit: '', category: st.category ?? 'övrigt', isAutoAdded: true,
          dishIds: [], isPurchased: false, isExcluded: false, homeAnswer: 'buy',
        })
      }
    }

    batch(() => {
      store.rebuildShoppingFromIngredients([...rebuilt, ...pantrySkipped.values()])
      recordStockUsage(week.id, rebuilt, (row, st) => row.amount ? usageFraction(row, st) : 0)
    })
  }

  /**
   * A row typed by hand goes on the list in its simple form ("Arla eko
   * mellanmjölk 1,5 %" → "arla mellanmjölk 1,5 %"), with what was typed kept
   * as a detail. When the same thing is already on the list, ask first.
   */
  function addManual() {
    const text = newItem.trim()
    if (!text) return
    const key = listKey(text)
    const existing = items.find(i => !i.isExcluded && !i.isPurchased && listKey(i.name) === key)
    if (existing && pendingAdd?.text !== text) { setPendingAdd({ text, existingId: existing.id }); return }
    addSeparately(text)
  }

  function addSeparately(text: string) {
    const name = shoppingName(text)
    store.addShoppingItem({
      name, details: detailsFor(text, name).length ? detailsFor(text, name) : undefined,
      ...typedAmount(), category: newCat,
      isAutoAdded: false, dishIds: [], isPurchased: false, isExcluded: false,
    })
    if (newCatTouched) setCategoryOverride(name, newCat)
    // "Lägg till separat" counts as an answer: don't suggest merging these again this week.
    if (pendingAdd) store.dismissMergeSuggestion(listKey(text))
    resetAdd()
  }

  /** Amount and unit typed in the add bar (empty when no amount was given). */
  function typedAmount(): { amount: string; unit: string } {
    const amount = newAmount.trim().replace(',', '.')
    return { amount, unit: amount ? newUnit.trim() : '' }
  }

  function mergeIntoExisting(text: string, existing: ShoppingItem) {
    const details = mergeDetails(existing.name, existing.details, detailsFor(text, existing.name))
    const typed = typedAmount()
    // Add the typed amount to the row's: same unit sums, g/kg/dl… convert; an empty row takes it as is.
    const amountPatch = !typed.amount ? {}
      : !existing.amount.trim() ? typed
      : computeMergedAmount([existing, { ...existing, ...typed }], settings.unitConversions)
    const patch: Partial<ShoppingItem> = {
      ...amountPatch,
      details,
      manual: existing.isAutoAdded ? true : existing.manual,
      homeAnswer: existing.homeAnswer ?? 'buy',
    }
    if ((details?.length ?? 0) > (existing.details?.length ?? 0)) {
      // The typed text may name another product ("Arla eko mellanmjölk"): a fresh row
      // (new id) without store picks, so every store matches it again.
      const { id: _id, mathem: _m, ica: _i, willys: _w, ...rest } = existing
      store.replaceShoppingItems([existing.id], { ...rest, ...patch })
    } else {
      store.updateShoppingItem(existing.id, patch)
    }
    resetAdd()
  }

  function resetAdd() {
    setPendingAdd(null)
    setNewItem('')
    setNewAmount('')
    setNewCat('övrigt')
    setNewCatTouched(false)
  }

  function markAllPurchased() {
    batch(() => items.filter(i => !i.isPurchased && !i.isExcluded).forEach(i =>
      store.updateShoppingItem(i.id, { isPurchased: true })
    ))
  }

  function approveMerge(suggestion: MergeSuggestion) {
    // Compute merged amount
    let mergedAmount = suggestion.suggestedAmount
    let mergedUnit   = suggestion.suggestedUnit

    if (!mergedAmount) {
      // Couldn't convert to grams; fall back to summing same-unit items, rest dropped
      const byUnit = new Map<string, number>()
      for (const item of suggestion.items) {
        const n = parseFloat(item.amount)
        if (isNaN(n)) continue
        const key = item.unit.toLowerCase()
        byUnit.set(key, (byUnit.get(key) ?? 0) + n)
      }
      if (byUnit.size === 1) {
        const [[unit, total]] = byUnit.entries()
        mergedUnit = unit
        mergedAmount = total.toFixed(1).replace(/\.0$/, '')
      }
    }

    // Replace the items with the merged one (keep category from first item)
    // A recipe row merged with one typed by hand stays a recipe row (so "Uppdatera från recept"
    // keeps it in step), remembering the hand-typed part in details and `manual`.
    const auto = suggestion.items.some(i => i.isAutoAdded)
    const extras = mergedExtras(suggestion.suggestedName, suggestion.items)
    store.replaceShoppingItems(suggestion.items.map(i => i.id), {
      name: suggestion.suggestedName,
      ...extras,
      manual: auto ? extras.manual : undefined,
      amount: mergedAmount,
      unit: mergedUnit,
      category: suggestion.items[0].category,
      isAutoAdded: auto,
      dishIds: [...new Set(suggestion.items.flatMap(i => i.dishIds ?? []))],
      isPurchased: false,
      isExcluded: false,
    })
  }

  async function runAiCleanup() {
    setAiLoading(true)
    setAiError(null)
    setAiResult(null)
    try {
      const active = items.filter(i => !i.isExcluded)
      const result = await cleanupShoppingList(active, settings)
      setAiResult(result)
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e))
    } finally {
      setAiLoading(false)
    }
  }

  function applyAiMerge(merge: AiCleanupResult['merges'][number]) {
    const mergeItems = merge.itemIds
      .map(id => items.find(i => i.id === id))
      .filter((i): i is ShoppingItem => !!i)
    if (mergeItems.length < 2) return

    const { amount, unit } = computeMergedAmount(mergeItems, settings.unitConversions)
    const auto = mergeItems.some(i => i.isAutoAdded)
    const extras = mergedExtras(merge.name, mergeItems)
    store.replaceShoppingItems(mergeItems.map(i => i.id), {
      name: merge.name,
      ...extras,
      manual: auto ? extras.manual : undefined,
      amount,
      unit,
      category: merge.category,
      isAutoAdded: auto,
      dishIds: [...new Set(mergeItems.flatMap(i => i.dishIds ?? []))],
      isPurchased: false,
      isExcluded: false,
    })
    setAiResult(r => r && { ...r, merges: r.merges.filter(m => m !== merge) })
  }

  function applyAiRecat(recat: AiCleanupResult['recategorizations'][number]) {
    store.updateShoppingItem(recat.itemId, { category: recat.category })
    const item = items.find(i => i.id === recat.itemId)
    if (item) setCategoryOverride(item.name, recat.category)
    setAiResult(r => r && { ...r, recategorizations: r.recategorizations.filter(x => x !== recat) })
  }

  function applyAiTranslation(tr: AiCleanupResult['translations'][number]) {
    store.updateShoppingItem(tr.itemId, { name: tr.name })
    setAiResult(r => r && { ...r, translations: r.translations.filter(x => x !== tr) })
  }

  function applyAllAi() {
    if (!aiResult) return
    batch(() => {
      for (const m of aiResult.merges) applyAiMerge(m)
      for (const r of aiResult.recategorizations) applyAiRecat(r)
      for (const t of aiResult.translations) applyAiTranslation(t)
    })
    setAiResult(null)
  }

  const guesses = useMemo(
    () => guessAtHome(items, settings, store.weeks, week.id),
    [items, settings, store.weeks, week.id],
  )

  const grouped = useMemo(() => {
    const asked = new Set(guesses.map(g => g.item.id))   // shown in "Har du redan hemma?" instead
    const visible = items.filter(i => !i.isExcluded && !asked.has(i.id) && (showPurchased || !i.isPurchased))
    const map = new Map<ShoppingCategory, ShoppingItem[]>()
    for (const cat of CATEGORY_ORDER) map.set(cat, [])
    for (const item of visible) {
      const list = map.get(item.category) ?? map.get('övrigt')!
      list.push(item)
    }
    // Within a category, keep ICA's sub-departments together (Pasta, Torra kryddor, Asiatiskt …).
    for (const list of map.values()) {
      list.sort((a, b) => subFor(a.name).localeCompare(subFor(b.name), 'sv'))
    }
    return [...map.entries()].filter(([, list]) => list.length > 0)
  }, [items, showPurchased, guesses])

  const suggestions = useMemo(
    () => computeMergeSuggestions(items, dismissed, settings.unitConversions),
    [items, dismissed, settings.unitConversions]
  )

  const dishNameById = useMemo(
    () => new Map(dishes.map(d => [d.id, d.name])),
    [dishes]
  )

  const mathemRunning = mathemJob.running && mathemJob.weekId === week.id

  const unpurchasedCount = items.filter(i => !i.isPurchased && !i.isExcluded).length

  // Prices from every store, fetched in the background as soon as the list
  // has rows without them. Each job tries a row once per session; the
  // comparison card offers to try again. ICA goes slowly on purpose.
  const mathemNeed = items.filter(i => !i.isPurchased && !i.isExcluded && !i.mathem).map(i => i.id).join()
  useEffect(() => {
    if (mathemNeed && !mathemJob.running) mathemJob.start(week.id, items)
  }, [mathemNeed, mathemJob.running, week.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const icaNeed = items.filter(i => needsIca(i, icaStore.id)).map(i => i.id).join()
  useEffect(() => {
    if (icaNeed && !icaJob.running) icaJob.start(week.id, icaStore.id, items)
  }, [icaNeed, icaJob.running, week.id, icaStore.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const willysNeed = items.filter(needsWillys).map(i => i.id).join()
  useEffect(() => {
    if (willysNeed && !willysJob.running) willysJob.start(week.id, items)
  }, [willysNeed, willysJob.running, week.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Rows that already have products: the prices come from the product index,
  // so ask the stores again in the background (most expensive row first) and
  // let new prices land on the rows.
  useEffect(() => {
    refreshPrices(items, icaStore.id)
  }, [week.id, icaStore.id, items.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  // Rows the user added (or said "Köp" to) that the AI struck out as "finns nog hemma": put them back.
  useEffect(() => {
    const patches = Object.fromEntries(items
      .filter(i => !i.isExcluded && !i.isPurchased && wanted(i))
      .map(i => [i.id, unskipPatch(i)] as const)
      .filter((e): e is [string, Partial<ShoppingItem>] => !!e[1]))
    if (Object.keys(patches).length) store.patchShoppingItems(week.id, patches)
  }, [items]) // eslint-disable-line react-hooks/exhaustive-deps

  const activeItems = items.filter(i => !i.isExcluded)
  const purchasedCount = activeItems.filter(i => i.isPurchased).length
  const progressPct = activeItems.length ? Math.round((purchasedCount / activeItems.length) * 100) : 0

  const waitingIds = useMemo(() => new Set(guesses.map(g => g.item.id)), [guesses])
  const withFees = !!settings.compareWithFees
  const cmp = useMemo(
    () => compareStores(items, waitingIds, icaStore.id,
      withFees ? (s, total) => feeBreakdown(feesOf(settings, s), total).total : undefined),
    [items, waitingIds, icaStore.id, withFees, settings],
  )
  // The household's pick, else the cheapest store, else ICA.
  const shop: ShopId = settings.preferredShop ?? cmp.cheapest ?? 'ica'
  const icaRunning = icaJob.running && icaJob.weekId === week.id
  const willysRunning = willysJob.running && willysJob.weekId === week.id
  const suggestionFor = (i: ShoppingItem) => suggestionOf(i, shop, icaStore.id)
  const editingItem = editingId ? items.find(i => i.id === editingId && suggestionFor(i) && !i.isExcluded) : undefined
  const compare = (
    <StoreCompare
      weekId={week.id}
      items={items}
      cmp={cmp}
      shop={shop}
      onShop={id => updateSettings({ preferredShop: id })}
      icaStore={icaStore}
    />
  )
  // The product picker goes first while it's open, so it's in view wherever you are in the list.
  const side = (
    <>
      {wide && editingItem && (
        <section aria-label={`Redigera ${editingItem.name}`} className="card p-1 space-y-1">
          <p className="px-3 pt-2.5 text-[15px] font-bold">
            {editingItem.name} <span className="text-[13px] font-normal text-ink-muted">{editingItem.amount} {editingItem.unit}</span>
          </p>
          {shop !== 'mathem'
            ? <StoreRowEditor adapter={shop === 'ica' ? ICA_ADAPTER : WILLYS_ADAPTER} item={editingItem} onUpdate={p => store.updateShoppingItem(editingItem.id, p)} onClose={() => setEditingId(null)} />
            : <MathemRowEditor item={editingItem} onUpdate={p => store.updateShoppingItem(editingItem.id, p)} onClose={() => setEditingId(null)} />}
        </section>
      )}
      {compare}
      <RemovedSection items={allItems} defaultOpen={wide && !editingItem} />
    </>
  )

  return (
    <div className={wide ? 'grid grid-cols-[minmax(0,1fr)_minmax(320px,380px)] gap-6 items-start' : 'max-w-2xl'}>
    <AnimatedDiv className="space-y-5 min-w-0">
      {/* Progress */}
      {activeItems.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-semibold">{purchasedCount} av {activeItems.length} klara</span>
            <button
              onClick={() => setShowPurchased(v => !v)}
              aria-pressed={showPurchased}
              className="text-ink-muted hover:text-ink font-medium"
            >
              {showPurchased ? 'Dölj handlade' : 'Visa handlade'}
            </button>
          </div>
          <div className="h-2 rounded-full bg-line overflow-hidden">
            <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-2 overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 md:flex-wrap pb-0.5 [scrollbar-width:none]">
        <button onClick={rebuildAutoItems} className="chip chip-off shrink-0 font-medium">
          <RefreshCw className="w-4 h-4" /> Uppdatera från recept
        </button>
        <button
          onClick={runAiCleanup}
          disabled={aiLoading}
          className="chip chip-off shrink-0 font-medium disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" /> {aiLoading ? 'Städar…' : 'Städa med AI'}
        </button>
        {unpurchasedCount > 0 && (
          <button onClick={markAllPurchased} className="chip chip-off shrink-0 font-medium">
            <CheckCheck className="w-4 h-4" /> Allt handlat ({unpurchasedCount})
          </button>
        )}
      </div>

      {!wide && compare}

      <AtHomeSection guesses={guesses} wide={wide} />

      {/* AI cleanup */}
      {aiError && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-sm rounded-3xl px-4 py-3">
          {aiError}
        </div>
      )}
      {aiResult && (
        <AiCleanupPanel
          result={aiResult}
          items={items}
          onApplyMerge={applyAiMerge}
          onApplyRecat={applyAiRecat}
          onApplyTranslation={applyAiTranslation}
          onApplyAll={applyAllAi}
          onDismiss={() => setAiResult(null)}
        />
      )}

      {/* Merge suggestions */}
      {suggestions.length > 0 && (
        <MergeSuggestionsPanel
          suggestions={suggestions}
          onApprove={approveMerge}
          onDismiss={(key) => store.dismissMergeSuggestion(key)}
        />
      )}

      {/* Grouped list */}
      {grouped.length === 0 ? (
        <div className="card px-6 py-10 text-center">
          <ShoppingCart className="w-8 h-8 text-ink-faint mx-auto mb-3" />
          <p className="text-[15px] font-semibold">Inköpslistan är tom</p>
          <p className="text-sm text-ink-muted mt-1">Tryck "Uppdatera från recept" eller lägg till varor nedan.</p>
        </div>
      ) : (
        <AnimatedDiv className="space-y-5">
          {grouped.map(([cat, catItems]) => (
            <section key={cat} className="space-y-2">
              <h2 className="eyebrow px-1 font-sans tracking-wider">{CATEGORY_LABELS[cat]}</h2>
              <AnimatedDiv className="card overflow-hidden divide-y divide-line-soft">
                {catItems.map(item => (
                  <ShoppingItemRow
                    key={item.id}
                    item={item}
                    recipeNames={(item.dishIds ?? []).map(id => dishNameById.get(id)).filter((n): n is string => !!n)}
                    shop={shop}
                    icaStore={icaStore}
                    pending={shop === 'ica'
                      ? (icaRunning && icaJob.pending.has(item.id) ? 'Väntar på ICA-priser…' : null)
                      : shop === 'willys'
                      ? (willysRunning && willysJob.pending.has(item.id) ? 'Söker på Willys…' : null)
                      : (mathemRunning && mathemJob.pending.has(item.id) ? 'Söker på Mathem…' : null)}
                    onToggle={() => store.updateShoppingItem(item.id, { isPurchased: !item.isPurchased })}
                    onExclude={() => markAtHome(item)}
                    onDelete={() => removeItem(item)}
                    onUpdate={(p) => store.updateShoppingItem(item.id, p)}
                    mathemOpen={editingId === item.id}
                    onMathemToggle={() => {
                      // Editing a row's products means shopping here: don't let the
                      // "cheapest" store switch under the user while they edit.
                      if (!settings.preferredShop) updateSettings({ preferredShop: shop })
                      setEditingId(id => id === item.id ? null : item.id)
                    }}
                    inlineEditor={!wide}
                  />
                ))}
              </AnimatedDiv>
            </section>
          ))}
        </AnimatedDiv>
      )}

      <IcaListSection
        items={items.filter(i => !i.isPurchased && !i.isExcluded)}
        defaultName={`Matplan ${formatWeekParts(week.id).title.replace('Vecka ', 'v.')}`}
      />

      {!wide && <RemovedSection items={allItems} />}

      {/* Add item — sticks above the tab bar on mobile so it stays in thumb reach */}
      <div className="sticky bottom-28 md:bottom-6 z-10 space-y-2">
        {pendingAdd && (() => {
          const existing = items.find(i => i.id === pendingAdd.existingId)
          if (!existing) return null
          const from = existing.isAutoAdded
            ? (existing.dishIds ?? []).map(id => dishNameById.get(id)).filter(Boolean).join(', ')
            : ''
          return (
            <div role="alertdialog" aria-label="Finns redan på listan" className="bg-amber-50 border border-amber-200 rounded-3xl px-4 py-3 space-y-2 shadow-[0_8px_24px_rgba(21,23,26,0.10)]">
              <p className="text-sm text-amber-900">
                <span className="font-semibold">{existing.name}</span>
                {(existing.amount || existing.unit) && <span> ({existing.amount} {existing.unit})</span>}
                {' '}finns redan på listan{from ? ` från ${from}` : ''}. Slå ihop med »{pendingAdd.text}{newAmount.trim() ? `, ${newAmount.trim()} ${newUnit.trim()}` : ''}«?
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => mergeIntoExisting(pendingAdd.text, existing)}
                  className="text-xs bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg font-medium"
                >
                  Slå ihop
                </button>
                <button
                  onClick={() => addSeparately(pendingAdd.text)}
                  className="text-xs border border-amber-300 text-amber-800 hover:bg-amber-100 px-3 py-1.5 rounded-lg"
                >
                  Lägg till som egen rad
                </button>
                <button
                  onClick={() => setPendingAdd(null)}
                  className="text-xs text-amber-800 hover:underline px-2 py-1.5"
                >
                  Avbryt
                </button>
              </div>
            </div>
          )
        })()}
        <div className="bg-white rounded-[28px] md:rounded-full shadow-[0_8px_24px_rgba(21,23,26,0.10),0_0_0_1px_rgba(21,23,26,0.06)] p-1.5 flex flex-wrap md:flex-nowrap items-center gap-2">
          {/* On mobile the name gets a full row; amount, unit and category share the row below */}
          <div className="basis-full md:basis-auto md:flex-1 min-w-0 flex items-center gap-2 pl-2.5">
          <Plus className="w-[18px] h-[18px] text-ink-muted shrink-0" />
          <input
            type="text"
            aria-label="Lägg till vara"
            placeholder="Lägg till vara"
            value={newItem}
            onChange={e => {
              setNewItem(e.target.value)
              setPendingAdd(null)
              if (!newCatTouched) setNewCat(categoryFor(e.target.value, 'övrigt', settings.categoryOverrides))
            }}
            onKeyDown={e => e.key === 'Enter' && addManual()}
            className="flex-1 min-w-0 h-10 bg-transparent text-base text-ink placeholder:text-ink-faint focus:outline-none"
          />
          </div>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Mängd"
            placeholder="Mängd"
            value={newAmount}
            onChange={e => setNewAmount(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addManual()}
            className="w-20 h-10 rounded-full bg-canvas px-3 text-base md:text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-brand-300"
          />
          <input
            type="text"
            list="shopping-units"
            aria-label="Enhet"
            placeholder="Enhet"
            value={newUnit}
            onChange={e => setNewUnit(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addManual()}
            className="w-20 h-10 rounded-full bg-canvas px-3 text-base md:text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-brand-300"
          />
          <datalist id="shopping-units">
            {UNIT_OPTIONS.map(u => <option key={u} value={u} />)}
          </datalist>
          <select
            aria-label="Kategori"
            value={newCat}
            onChange={e => { setNewCat(e.target.value as ShoppingCategory); setNewCatTouched(true) }}
            className="h-10 flex-1 md:flex-none min-w-0 md:max-w-[140px] rounded-full bg-canvas px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand-300"
          >
            {CATEGORY_ORDER.map(c => (
              <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
            ))}
          </select>
          <button
            onClick={addManual}
            disabled={!newItem.trim()}
            aria-label="Lägg till"
            className="w-10 h-10 rounded-full bg-brand-600 hover:bg-brand-700 text-white flex items-center justify-center shrink-0 disabled:opacity-40"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>
      </div>
    </AnimatedDiv>
    {wide && (
      // Follows the scroll, and never gets taller than the window: if it does, it scrolls on its own.
      <aside
        ref={asideRef}
        className="sticky top-3 max-h-[calc(100dvh-96px)] overflow-y-auto overscroll-contain -mx-1 px-1 pb-3 [scrollbar-width:thin]"
      >
        <AnimatedDiv className="space-y-4">{side}</AnimatedDiv>
      </aside>
    )}
    </div>
  )
}

function MergeSuggestionsPanel({
  suggestions, onApprove, onDismiss,
}: {
  suggestions: MergeSuggestion[]
  onApprove: (s: MergeSuggestion) => void
  onDismiss: (key: string) => void
}) {
  const [open, setOpen] = useState(true)

  return (
    <div className="bg-amber-50 border border-amber-200 rounded-3xl overflow-hidden">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between px-4 py-3 text-left"
      >
        <span className="text-sm font-semibold text-amber-800">
          Förslag på sammanslagning ({suggestions.length})
        </span>
        <span className="text-amber-500 text-xs">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <AnimatedDiv className="divide-y divide-amber-100 border-t border-amber-200">
          {suggestions.map(s => (
            <div key={s.key} className="px-4 py-3 space-y-2">
              <div className="flex flex-wrap gap-1 items-center text-sm text-ink-soft">
                {s.items.map((item, i) => (
                  <span key={item.id}>
                    {i > 0 && <span className="text-ink-faint mx-1">+</span>}
                    <span className="font-medium">{item.name}</span>
                    {(item.amount || item.unit) && (
                      <span className="text-ink-faint ml-1">({item.amount} {item.unit})</span>
                    )}
                    {!item.isAutoAdded && <span className="text-ink-faint ml-1">· tillagd för hand</span>}
                    {item.details?.length ? <span className="text-ink-faint ml-1">· {item.details.join(', ')}</span> : null}
                  </span>
                ))}
                {s.suggestedAmount && (
                  <>
                    <span className="text-ink-faint mx-1">→</span>
                    <span className="font-medium text-amber-800">
                      {s.suggestedName} ({s.suggestedAmount} {s.suggestedUnit})
                    </span>
                  </>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => onApprove(s)}
                  className="text-xs bg-amber-600 hover:bg-amber-700 text-white px-3 py-1 rounded-lg font-medium"
                >
                  Slå ihop
                </button>
                <button
                  onClick={() => onDismiss(s.key)}
                  className="text-xs border border-amber-300 text-amber-700 hover:bg-amber-100 px-3 py-1 rounded-lg"
                >
                  Behåll separat
                </button>
              </div>
            </div>
          ))}
        </AnimatedDiv>
      )}
    </div>
  )
}

function AiCleanupPanel({
  result, items, onApplyMerge, onApplyRecat, onApplyTranslation, onApplyAll, onDismiss,
}: {
  result: AiCleanupResult
  items: ShoppingItem[]
  onApplyMerge: (m: AiCleanupResult['merges'][number]) => void
  onApplyRecat: (r: AiCleanupResult['recategorizations'][number]) => void
  onApplyTranslation: (t: AiCleanupResult['translations'][number]) => void
  onApplyAll: () => void
  onDismiss: () => void
}) {
  const nameOf = (id: string) => items.find(i => i.id === id)?.name ?? '?'
  const total = result.merges.length + result.recategorizations.length + result.translations.length

  if (total === 0) {
    return (
      <div className="bg-violet-50 border border-violet-200 rounded-3xl px-4 py-3 flex items-center justify-between">
        <span className="text-sm text-violet-800">AI hittade inget att städa. 🎉</span>
        <button onClick={onDismiss} className="text-violet-400 hover:text-violet-600 text-sm">✕</button>
      </div>
    )
  }

  return (
    <div className="bg-violet-50 border border-violet-200 rounded-3xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-sm font-semibold text-violet-800">AI-förslag ({total})</span>
        <div className="flex gap-2">
          <button
            onClick={onApplyAll}
            className="text-xs bg-violet-600 hover:bg-violet-700 text-white px-3 py-1 rounded-lg font-medium"
          >
            Tillämpa alla
          </button>
          <button
            onClick={onDismiss}
            className="text-xs border border-violet-300 text-violet-700 hover:bg-violet-100 px-3 py-1 rounded-lg"
          >
            Stäng
          </button>
        </div>
      </div>

      <AnimatedDiv className="divide-y divide-violet-100 border-t border-violet-200">
        {result.merges.map((m, idx) => (
          <div key={`m${idx}`} className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-sm text-ink-soft">
              <span className="text-violet-500 text-xs uppercase mr-2">Slå ihop</span>
              {m.itemIds.map(nameOf).join(' + ')}
              <span className="text-ink-faint mx-1">→</span>
              <span className="font-medium text-violet-800">{m.name}</span>
            </span>
            <button
              onClick={() => onApplyMerge(m)}
              className="text-xs bg-violet-600 hover:bg-violet-700 text-white px-3 py-1 rounded-lg font-medium shrink-0"
            >
              Tillämpa
            </button>
          </div>
        ))}
        {result.recategorizations.map((r, idx) => (
          <div key={`r${idx}`} className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-sm text-ink-soft">
              <span className="text-violet-500 text-xs uppercase mr-2">Kategori</span>
              <span className="font-medium">{nameOf(r.itemId)}</span>
              <span className="text-ink-faint mx-1">→</span>
              <span className="font-medium text-violet-800">{CATEGORY_LABELS[r.category]}</span>
            </span>
            <button
              onClick={() => onApplyRecat(r)}
              className="text-xs bg-violet-600 hover:bg-violet-700 text-white px-3 py-1 rounded-lg font-medium shrink-0"
            >
              Tillämpa
            </button>
          </div>
        ))}
        {result.translations.map((t, idx) => (
          <div key={`t${idx}`} className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-sm text-ink-soft">
              <span className="text-violet-500 text-xs uppercase mr-2">Översätt</span>
              <span className="font-medium">{nameOf(t.itemId)}</span>
              <span className="text-ink-faint mx-1">→</span>
              <span className="font-medium text-violet-800">{t.name}</span>
            </span>
            <button
              onClick={() => onApplyTranslation(t)}
              className="text-xs bg-violet-600 hover:bg-violet-700 text-white px-3 py-1 rounded-lg font-medium shrink-0"
            >
              Tillämpa
            </button>
          </div>
        ))}
      </AnimatedDiv>
    </div>
  )
}

function ShoppingItemRow({
  item, recipeNames, shop, icaStore, pending, onToggle, onExclude, onDelete, onUpdate, mathemOpen, onMathemToggle, inlineEditor,
}: {
  item: ShoppingItem
  recipeNames: string[]
  shop: ShopId
  icaStore: { id: string; name: string }
  /** Text while the chosen store's job is still looking for this row. */
  pending: string | null
  mathemOpen: boolean
  onMathemToggle: () => void
  inlineEditor: boolean
  onToggle: () => void
  onExclude: () => void
  onDelete: () => void
  onUpdate: (p: Partial<ShoppingItem>) => void
}) {
  const [editing, setEditing] = useState(false)
  // The cheapest other store's price, small under this one's, so every row compares.
  const others = SHOPS.filter(x => x !== shop).map(x => ({ x, sug: suggestionOf(item, x, icaStore.id) }))
  const cheaper = others
    .map(o => ({ ...o, cost: rowCost(o.sug) }))
    .filter((o): o is typeof o & { cost: number } => o.cost != null)
    .sort((p, q) => p.cost - q.cost)[0]
  const missing = others.find(o => o.sug && !o.sug.product && o.sug.note !== 'Inte en vara')
  const other = cheaper
    ? `${shopName(cheaper.x, icaStore)} ${kr(cheaper.cost)}`
    : missing ? `Finns inte hos ${shopName(missing.x, icaStore)}` : undefined
  const lineProps = { item, onUpdate, open: mathemOpen, onToggle: onMathemToggle, inlineEditor, other }

  return (
    // The row's own root must not be an animated list, or its fade-out is cancelled on removal.
    <div>
    <div className="flex items-center gap-1 pl-2 pr-1.5 min-h-[56px]">
      {/* Purchased checkbox */}
      <button
        onClick={onToggle}
        role="checkbox"
        aria-checked={item.isPurchased}
        aria-label={item.name}
        className="w-11 h-11 shrink-0 flex items-center justify-center"
      >
        <span className={`w-6 h-6 rounded-lg flex items-center justify-center transition-colors
          ${item.isPurchased ? 'bg-brand-600 text-white' : 'border-2 border-ink-faint/60'}`}>
          {item.isPurchased && <Check className="w-4 h-4" strokeWidth={3} />}
        </span>
      </button>

      {/* Name & amount */}
      {editing ? (
        <div className="flex flex-1 gap-2 py-2 items-center min-w-0">
          <input
            autoFocus
            aria-label="Namn"
            value={item.name}
            onChange={e => onUpdate({ name: e.target.value })}
            className="cell flex-1 text-base"
          />
          <input
            aria-label="Mängd"
            value={item.amount}
            onChange={e => onUpdate({ amount: e.target.value })}
            placeholder="Mängd"
            className="cell w-16 text-base"
          />
          <input
            aria-label="Enhet"
            value={item.unit}
            onChange={e => onUpdate({ unit: e.target.value })}
            placeholder="Enhet"
            className="cell w-14 text-base"
          />
          <button onClick={() => setEditing(false)} className="h-10 px-3 rounded-full bg-ink text-white text-sm font-semibold shrink-0">Klar</button>
        </div>
      ) : (
        <button onClick={() => setEditing(true)} className="flex-1 min-w-0 text-left py-2">
          <span className="flex items-baseline gap-2">
            <span className={`text-[15px] font-medium truncate ${item.isPurchased ? 'line-through text-ink-faint' : 'text-ink'}`}>
              {item.name}
            </span>
            {(item.amount || item.unit) && (item.isPurchased || !isSteppable(item.amount)) && (
              <span className={`text-[13px] whitespace-nowrap ${item.isPurchased ? 'text-ink-faint' : 'text-ink-muted'}`}>
                {item.amount} {item.unit}
              </span>
            )}
          </span>
          {item.details?.length && !item.isPurchased ? (
            <span className="block text-[12px] leading-snug text-ink-muted mt-0.5 truncate" title={item.details.join(' · ')}>
              {item.details.join(' · ')}
            </span>
          ) : null}
          {recipeNames.length > 0 && !item.isPurchased && (
            <span className="flex flex-wrap gap-1 mt-1">
              {recipeNames.map(name => (
                <span
                  key={name}
                  className="text-[11px] leading-tight bg-mint text-mint-ink rounded-full px-2 py-0.5"
                >
                  {name}
                </span>
              ))}
            </span>
          )}
        </button>
      )}

      {/* Quantity stepper */}
      {!editing && !item.isPurchased && (
        <QuantityStepper item={item} onUpdate={onUpdate} />
      )}

      {/* Actions */}
      {!editing && (
        <div className="flex shrink-0">
          <button
            onClick={onExclude}
            title="Har hemma"
            aria-label={`${item.name}: har hemma`}
            className="w-10 h-10 rounded-full flex items-center justify-center text-ink-faint hover:text-brand-700 hover:bg-canvas"
          >
            <Home className="w-[18px] h-[18px]" />
          </button>
          <button
            onClick={onDelete}
            title="Ta bort"
            aria-label={`Ta bort ${item.name}`}
            className="w-10 h-10 rounded-full flex items-center justify-center text-ink-faint hover:text-red-700 hover:bg-red-50"
          >
            <X className="w-[18px] h-[18px]" />
          </button>
        </div>
      )}
    </div>
    <AnimatedDiv>
    {!editing && !item.isPurchased && (
      shop === 'mathem'
        ? item.mathem
          ? <MathemSuggestionLine {...lineProps} />
          : pending && <p className="pl-[52px] pb-2 -mt-1 text-[12px] text-ink-faint">{pending}</p>
        : suggestionOf(item, shop, icaStore.id)
          ? <StoreSuggestionLine adapter={shop === 'ica' ? ICA_ADAPTER : WILLYS_ADAPTER} {...lineProps} />
          : pending && <p className="pl-[52px] pb-2 -mt-1 text-[12px] text-ink-faint">{pending}</p>
    )}
    </AnimatedDiv>
    </div>
  )
}

function QuantityStepper({
  item, onUpdate,
}: {
  item: ShoppingItem
  onUpdate: (p: Partial<ShoppingItem>) => void
}) {
  const current = parseFloat(item.amount.replace(',', '.'))
  const numeric = !isNaN(current)
  // Free-text amounts ("en näve") can't be stepped; edit them by tapping the name
  if (!isSteppable(item.amount)) return null

  const value = numeric ? current : 0
  const step  = amountStep(item.unit, value)

  function change(dir: 1 | -1) {
    const next = Math.max(0, value + dir * amountStep(item.unit, dir < 0 ? value - 0.0001 : value))
    if (next === 0) onUpdate({ amount: '', unit: '' })
    else onUpdate({ amount: formatAmount(next), unit: item.unit || 'st' })
  }

  return (
    <div className="flex items-center shrink-0 rounded-full bg-canvas text-sm">
      <button
        onClick={() => change(-1)}
        disabled={value <= 0}
        aria-label={`Minska mängd ${item.name}`}
        className="w-8 h-8 rounded-full text-ink-muted hover:text-ink hover:bg-line-soft disabled:opacity-30"
      >−</button>
      <span className="min-w-[1.75rem] px-0.5 text-center text-[13px] font-medium text-ink tabular-nums whitespace-nowrap">
        {numeric ? `${formatAmount(value)}${item.unit ? ` ${item.unit}` : ''}` : '–'}
      </span>
      <button
        onClick={() => change(1)}
        aria-label={`Öka mängd ${item.name}`}
        title={`+${formatAmount(step)} ${item.unit || 'st'}`}
        className="w-8 h-8 rounded-full text-ink-muted hover:text-ink hover:bg-line-soft"
      >+</button>
    </div>
  )
}
