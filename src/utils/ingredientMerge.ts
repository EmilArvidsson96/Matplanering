import { v4 as uuid } from 'uuid'
import type { ShoppingItem, UnitConversion } from '../types'
import { toGrams, formatGrams } from './unitConversions'
import { listKey, mergeDetails } from './productMatch'

function formatAmount(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '')
}

function collectDishIds(items: ShoppingItem[]): string[] {
  return [...new Set(items.flatMap(i => i.dishIds ?? []))]
}

/** What a merged row keeps from all its rows: details, whether someone wanted it by hand, and a "Köp" answer. */
export function mergedExtras(name: string, items: ShoppingItem[]): Pick<ShoppingItem, 'details' | 'manual' | 'homeAnswer'> {
  return {
    // Already answered "Köp", or typed by hand (then you want to buy it): don't ask "Har du hemma?" again.
    homeAnswer: items.some(i => i.homeAnswer === 'buy' || !i.isAutoAdded) ? 'buy' : undefined,
    details: mergeDetails(name, ...items.map(i => i.details), items.map(i => i.name)),
    manual: items.some(i => i.manual || !i.isAutoAdded) || undefined,
  }
}

function mergeGroup(items: ShoppingItem[], customConversions: UnitConversion[]): ShoppingItem[] {
  if (items.length === 1) return items

  const dishIds = collectDishIds(items)
  const details = mergeDetails(items[0].name, ...items.map(i => i.details))
  const units = new Set(items.map(i => i.unit.toLowerCase()))

  if (units.size === 1) {
    const total = items.reduce((sum, item) => {
      const n = parseFloat(item.amount)
      return sum + (isNaN(n) ? 0 : n)
    }, 0)
    return [{ ...items[0], id: uuid(), amount: formatAmount(total), dishIds, details }]
  }

  // Try converting everything to grams
  let totalGrams = 0
  let allConverted = true
  for (const item of items) {
    const n = parseFloat(item.amount)
    if (isNaN(n)) { allConverted = false; break }
    const g = toGrams(n, item.unit, item.name, customConversions)
    if (g === null) { allConverted = false; break }
    totalGrams += g
  }

  if (allConverted) {
    const { amount, unit } = formatGrams(totalGrams)
    return [{ ...items[0], id: uuid(), amount, unit, dishIds, details }]
  }

  // Fall back: group by unit and merge within each unit group
  const byUnit = new Map<string, ShoppingItem[]>()
  for (const item of items) {
    const k = item.unit.toLowerCase()
    if (!byUnit.has(k)) byUnit.set(k, [])
    byUnit.get(k)!.push(item)
  }
  const result: ShoppingItem[] = []
  for (const [, group] of byUnit) {
    result.push(...mergeGroup(group, customConversions))
  }
  return result
}

/** Compute the combined amount/unit for an arbitrary set of items (used by AI merges). */
export function computeMergedAmount(
  items: ShoppingItem[],
  customConversions: UnitConversion[],
): { amount: string; unit: string } {
  const merged = mergeGroup(items, customConversions)
  return { amount: merged[0].amount, unit: merged[0].unit }
}

/** Merge shopping items that have identical names (case-insensitive). */
export function mergeExactDuplicates(
  items: ShoppingItem[],
  customConversions: UnitConversion[],
): ShoppingItem[] {
  const groups = new Map<string, ShoppingItem[]>()
  for (const item of items) {
    const key = item.name.toLowerCase()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }
  const result: ShoppingItem[] = []
  for (const [, group] of groups) {
    result.push(...mergeGroup(group, customConversions))
  }
  return result
}

export interface MergeSuggestion {
  key: string            // normalized fullKey – used to dismiss
  items: ShoppingItem[]  // 2+ items that could be merged
  suggestedName: string  // shortest/simplest name from the group
  suggestedAmount: string
  suggestedUnit: string
}

/**
 * Rows that are the same thing to buy (e.g. "lök" + "hackad lök", or a row
 * added by hand and the same ingredient from a recipe), so the user can say
 * whether to merge them.
 */
export function computeMergeSuggestions(
  items: ShoppingItem[],
  dismissed: string[],
  customConversions: UnitConversion[],
): MergeSuggestion[] {
  const dismissedSet = new Set(dismissed)
  const groups = new Map<string, ShoppingItem[]>()

  for (const item of items) {
    if (item.isExcluded || item.deletedAt || item.isPurchased) continue
    const fullKey = listKey(item.name)
    if (!fullKey) continue
    if (!groups.has(fullKey)) groups.set(fullKey, [])
    groups.get(fullKey)!.push(item)
  }

  const suggestions: MergeSuggestion[] = []

  for (const [fullKey, group] of groups) {
    if (dismissedSet.has(fullKey)) continue
    if (group.length < 2) continue

    // Try to compute a merged amount
    let totalGrams = 0
    let allConverted = true
    for (const item of group) {
      const n = parseFloat(item.amount)
      if (isNaN(n)) { allConverted = false; break }
      const g = toGrams(n, item.unit, item.name, customConversions)
      if (g === null) { allConverted = false; break }
      totalGrams += g
    }

    const suggestedName = group.reduce((best, item) =>
      item.name.length < best.name.length ? item : best
    ).name

    let suggestedAmount = ''
    let suggestedUnit = ''
    if (allConverted) {
      const fmt = formatGrams(totalGrams)
      suggestedAmount = fmt.amount
      suggestedUnit = fmt.unit
    }

    suggestions.push({ key: fullKey, items: group, suggestedName, suggestedAmount, suggestedUnit })
  }

  return suggestions
}
