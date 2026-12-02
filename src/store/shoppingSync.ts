/**
 * Keeps the recipe rows of a week's shopping list in step with its meals.
 *
 * Each recipe row remembers the ingredients it is made of (`sources`). When
 * the meals change, what they need now is matched to the rows that already
 * hold it, by ingredient key, so merged, renamed and translated rows keep
 * their place. Only rows whose ingredients changed get a new amount; the
 * rest of the row stays as it was (bought, at home, removed, store product).
 * Rows nothing needs any more go away and new needs become new rows.
 * Rows the household added by hand are never touched.
 */
import { v4 as uuid } from 'uuid'
import type {
  AppSettings, Dish, PlannedMeal, ShoppingCategory, ShoppingItem, ShoppingSource, StockItem, UnitConversion, WeekPlan,
} from '../types'
import { useLibraryStore } from './libraryStore'
import { useSettingsStore } from './settingsStore'
import { componentCookPortions, isExtraMeal } from '../utils/weekUtils'
import { categoryFor } from '../data/categories'
import { ingredientKey, listKey, shoppingName, mergeDetails, estimatePacks, findPreference } from '../utils/productMatch'
import { toGrams, formatGrams } from '../utils/unitConversions'
import { lookupByKey, stockLevel, usageFraction } from '../utils/stock'

interface Need extends ShoppingSource {
  /** The simple form that goes on the list ("färsk hackad koriander" → "koriander"). */
  simple: string
  key: string
  category: ShoppingCategory
  pantry: boolean
}

/** Meals whose recipes are shopped for: everything but leftovers, as long as it has a recipe. */
export function shoppingMeals(meals: PlannedMeal[]): PlannedMeal[] {
  return meals.filter(m => !(m.isRemainder && !isExtraMeal(m)) && m.components.some(c => c.dishId))
}

/** Everything about the meals that changes what to buy. */
export function shoppingInputsKey(meals: PlannedMeal[]): string {
  return JSON.stringify(meals.map(m => [
    m.id, !!m.isRemainder, m.kind ?? 'meal', !!m.skipShopping, m.freezePortions ?? 0,
    m.components.map(c => [c.dishId, c.portionsMode, c.portions]),
  ]))
}

const fmt = (n: number) => n.toFixed(1).replace(/\.0$/, '')
const unitOf = (unit: string) => unit.trim().toLowerCase()
const inGrams = (unit: string, name: string, conv: UnitConversion[]) => toGrams(1, unit, name, conv) !== null

function needsOf(meals: PlannedMeal[], dishes: Dish[], settings: AppSettings): Need[] {
  const pantry = new Set(settings.pantryItems.map(p => p.toLowerCase()))
  const byId = new Map(dishes.map(d => [d.id, d]))
  const needs: Need[] = []
  for (const meal of shoppingMeals(meals)) {
    if (meal.skipShopping) continue
    for (const comp of meal.components) {
      const dish = comp.dishId ? byId.get(comp.dishId) : undefined
      if (!dish) continue
      // Includes extra portions for the freezer and baking batches.
      const portions = componentCookPortions(comp, meal)
      for (const ing of dish.ingredients) {
        const name = ing.name.trim()
        if (!name) continue
        // The list holds the ingredient in its simplest form, which is also what the stores are searched for.
        const simple = shoppingName(name)
        const amount = Number.isFinite(ing.amount) ? ing.amount * portions / (ing.portionsBase || 1) : 0
        needs.push({
          mealId: meal.id, dishId: dish.id, name, amount: Math.round(amount * 100) / 100, unit: ing.unit ?? '',
          simple,
          key: listKey(name),
          category: categoryFor(simple, ing.category, settings.categoryOverrides),
          pantry: pantry.has(name.toLowerCase()) || pantry.has(simple.toLowerCase()),
        })
      }
    }
  }
  return needs
}

const toSource = ({ mealId, dishId, name, amount, unit }: Need): ShoppingSource => ({ mealId, dishId, name, amount, unit })

const signature = (sources: ShoppingSource[]) =>
  sources.map(s => `${s.mealId}|${s.dishId}|${s.name}|${s.amount}|${s.unit}`).sort().join('\n')

/**
 * The keys a row stands for: its own name and every recipe ingredient in it
 * (rows saved before names were simplified match through their simple form).
 */
function keysOf(row: ShoppingItem): Set<string> {
  return new Set([listKey(row.name), ingredientKey(row.name), ...(row.sources ?? []).map(s => listKey(s.name))])
}

/** Of the rows with the right key, the one whose amount this need can be added to. */
function pickRow(rows: ShoppingItem[], need: Need, conv: UnitConversion[]): ShoppingItem | undefined {
  const parts = (r: ShoppingItem) => r.sources?.length ? r.sources : [{ name: r.name, unit: r.unit }]
  const unit = unitOf(need.unit)
  return rows.find(r => parts(r).some(p => unitOf(p.unit) === unit))
    ?? (inGrams(need.unit, need.name, conv)
      ? rows.find(r => parts(r).every(p => inGrams(p.unit, p.name, conv)))
      : undefined)
    // A row without an amount (a stock item, say) takes any unit.
    ?? rows.find(r => !r.sources?.length && !r.amount)
}

/** One amount for these parts: summed, else in grams, else listed per unit. */
function combine(parts: { name: string; amount: number; unit: string }[], conv: UnitConversion[]): { amount: string; unit: string } {
  const byUnit = new Map<string, { unit: string; total: number }>()
  for (const p of parts) {
    const g = byUnit.get(unitOf(p.unit)) ?? { unit: p.unit.trim(), total: 0 }
    g.total += p.amount
    byUnit.set(unitOf(p.unit), g)
  }
  const groups = [...byUnit.values()]
  if (groups.length === 1) return { amount: fmt(groups[0].total), unit: groups[0].unit }
  let grams = 0
  for (const p of parts) {
    const g = toGrams(p.amount, p.unit, p.name, conv)
    if (g === null) { grams = NaN; break }
    grams += g
  }
  if (Number.isFinite(grams)) return formatGrams(grams)
  return { amount: '', unit: groups.map(g => `${fmt(g.total)} ${g.unit}`.trim()).join(' + ') }
}

/** Needs with the same key go on one row, unless their units can't be added up. */
function splitByUnit(group: Need[], conv: UnitConversion[]): Need[][] {
  const units = new Set(group.map(n => unitOf(n.unit)))
  if (units.size === 1 || group.every(n => inGrams(n.unit, n.name, conv))) return [group]
  const byUnit = new Map<string, Need[]>()
  for (const n of group) byUnit.set(unitOf(n.unit), [...(byUnit.get(unitOf(n.unit)) ?? []), n])
  return [...byUnit.values()]
}

/** Store suggestions follow the new amount, unless the pack count is fixed. */
function repack<T extends { product: { packSize: string } | null; quantity: number; note?: string }>(
  s: T | undefined, row: ShoppingItem, fixed: boolean,
): T | undefined {
  if (!s?.product || fixed || s.note === 'Förrådsvara') return s
  return { ...s, quantity: estimatePacks(row.amount, row.unit, s.product.packSize) ?? s.quantity }
}

function updateRow(r: ShoppingItem, needs: Need[], settings: AppSettings): ShoppingItem {
  const sources = needs.map(toSource)
  const same = !!r.sources && signature(r.sources) === signature(sources)
  // Taken out of "Alltid hemma" since: back on the list.
  const pantryGone = r.isExcluded && r.excludedReason === 'pantry' && !needs.some(n => n.pantry)
  if (same && !pantryGone) return r
  const row: ShoppingItem = {
    ...r,
    sources,
    dishIds: [...new Set(sources.map(s => s.dishId))],
    ...(pantryGone ? { isExcluded: false, excludedReason: undefined, excludedAt: undefined } : {}),
  }
  if (same) return row
  Object.assign(row, combine(needs, settings.unitConversions))
  // The recipes' own wording; what was added by hand (merged in earlier) stays too.
  row.details = mergeDetails(row.name, needs.map(n => n.name), r.manual ? r.details : undefined)
  const fixed = findPreference(row.name, settings.productPreferences)?.fixedQuantity != null
  row.mathem = repack(row.mathem, row, fixed)
  row.ica = repack(row.ica, row, fixed)
  row.willys = repack(row.willys, row, fixed)
  return row
}

function newRow(group: Need[], conv: UnitConversion[]): ShoppingItem {
  const pantry = group.some(n => n.pantry)
  const name = group.reduce((a, b) => (b.simple.length < a.simple.length ? b : a)).simple
  return {
    id: uuid(),
    name,
    details: mergeDetails(name, group.map(n => n.name)),
    ...combine(group, conv),
    category: group[0].category,
    isAutoAdded: true,
    dishIds: [...new Set(group.map(n => n.dishId))],
    isPurchased: false,
    // In "Alltid hemma": shown under Borttagna, so it can be brought back for one week.
    isExcluded: pantry,
    ...(pantry ? { excludedReason: 'pantry' as const } : {}),
    sources: group.map(toSource),
  }
}

const isOut = (stock: StockItem | undefined) => !!stock && stockLevel(stock).state === 'out'

/** The week's shopping list with its recipe rows in step with its meals (the same array if nothing changed). */
export function syncShoppingRows(plan: WeekPlan, dishes: Dish[], settings: AppSettings): ShoppingItem[] {
  const conv = settings.unitConversions
  const list = plan.shoppingList
  const tracked = list.filter(r => r.isAutoAdded)
  const keys = new Map(tracked.map(r => [r.id, keysOf(r)]))

  const held = new Map<string, Need[]>()
  const fresh = new Map<string, Need[]>()
  for (const need of needsOf(plan.meals, dishes, settings)) {
    const row = pickRow(tracked.filter(r => keys.get(r.id)!.has(need.key)), need, conv)
    if (row) held.set(row.id, [...(held.get(row.id) ?? []), need])
    else fresh.set(need.key, [...(fresh.get(need.key) ?? []), need])
  }

  const next: ShoppingItem[] = []
  for (const r of list) {
    if (!r.isAutoAdded) { next.push(r); continue }
    const needs = held.get(r.id)
    if (needs) { next.push(updateRow(r, needs, settings)); continue }
    // No meal needs it now. Also wanted by hand: it stays, as a hand-added row.
    if (r.manual) {
      next.push({ ...r, amount: '', unit: '', isAutoAdded: false, manual: undefined, dishIds: [], sources: undefined })
      continue
    }
    // A stock item that ran out stays too: it's bought anyway.
    if (isOut(settings.stockItems?.[ingredientKey(r.name)])) {
      next.push(r.sources?.length ? { ...r, sources: [], dishIds: [], amount: '', unit: '' } : r)
    }
  }
  for (const group of fresh.values()) {
    for (const part of splitByUnit(group, conv)) next.push(newRow(part, conv))
  }

  // Stock items marked as out go on the list even when no recipe needs them.
  const covered = new Set(next.flatMap(r => [...keysOf(r)]))
  for (const [key, st] of Object.entries(settings.stockItems ?? {})) {
    if (!isOut(st) || covered.has(key)) continue
    next.push({
      id: uuid(), name: st.name, amount: '', unit: '', category: st.category ?? 'övrigt', isAutoAdded: true,
      dishIds: [], isPurchased: false, isExcluded: false, homeAnswer: 'buy',
    })
  }

  const changed = next.length !== list.length || next.some((r, i) => r !== list[i])
  return changed ? next : list
}

/**
 * The plan with its shopping list in step with its meals (the same plan if
 * nothing changed). Also records this week's planned use of stock items.
 */
export function withSyncedShopping(plan: WeekPlan): WeekPlan {
  const { dishes } = useLibraryStore.getState()
  // Library not loaded yet: every recipe row would look unneeded.
  if (dishes.length === 0) return plan
  const list = syncShoppingRows(plan, dishes, useSettingsStore.getState().settings)
  if (list === plan.shoppingList) return plan
  recordStockUsage(
    plan.id,
    list.filter(r => r.isAutoAdded && r.excludedReason !== 'pantry'),
    (row, st) => row.amount ? usageFraction(row, st) : 0,
  )
  return { ...plan, shoppingList: list }
}

/** Record this week's planned use of each stock item (idempotent per week). */
export function recordStockUsage(weekId: string, items: ShoppingItem[], usageFor: (row: ShoppingItem, s: StockItem) => number) {
  const { settings, update } = useSettingsStore.getState()
  const stocks = settings.stockItems
  if (!stocks) return
  const totals: Record<string, number> = {}
  for (const row of items) {
    const hit = lookupByKey(row.name, stocks)
    if (!hit) continue
    const f = usageFor(row, hit[1])
    const prev = totals[hit[0]] ?? 0
    totals[hit[0]] = prev < 0 || !Number.isFinite(f) ? -1 : prev + f
  }
  const next = { ...stocks }
  let changed = false
  for (const [key, s] of Object.entries(stocks)) {
    const used = totals[key] ?? 0
    if ((s.usage?.[weekId] ?? 0) === used) continue
    next[key] = { ...s, usage: { ...s.usage, [weekId]: used } }
    changed = true
  }
  if (changed) update({ stockItems: next })
}
