/**
 * Parts of a recipe ("delmoment"): "Hoisinkyckling med gurksallad" is made of
 * a hoisin chicken and a cucumber salad. Each ingredient and step can name the
 * part it belongs to (Ingredient.part, RecipeStep.part). Parts come from the
 * recipe site's own sub-headings when a recipe is fetched or pasted, from the
 * AI split in the recipe view, or are typed in the editor. A part can be found
 * in the search and swapped for another recipe's (replacePart).
 */
import { v4 as uuid } from 'uuid'
import type { Dish, Ingredient, RecipeStep } from '../types'

export const partKey = (s: string | undefined) => (s ?? '').trim().toLowerCase()

/** A heading as a part name: "TILL GURKSALLADEN:" → "Till gurksalladen". */
export function cleanPartName(s: string): string {
  const t = s.replace(/[:：]\s*$/, '').replace(/\s+/g, ' ').trim()
  const lower = t === t.toUpperCase() ? t.toLowerCase() : t
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** The recipe's named parts, in the order they first appear (ingredients, then steps). */
export function partsOf(dish: Pick<Dish, 'ingredients' | 'instructions'>): string[] {
  const seen = new Map<string, string>()
  for (const x of [...dish.ingredients, ...(dish.instructions ?? [])]) {
    const k = partKey(x.part)
    if (k && !seen.has(k)) seen.set(k, x.part!.trim())
  }
  return [...seen.values()]
}

/**
 * Items grouped by part, in order of first appearance. Items without a part
 * come first, under no heading. One group (no parts) when none are named.
 */
export function groupByPart<T extends { part?: string }>(items: T[]): Array<{ part: string | undefined; items: T[] }> {
  const groups = new Map<string, { part: string | undefined; items: T[] }>()
  groups.set('', { part: undefined, items: [] })
  for (const x of items) {
    const k = partKey(x.part)
    if (!groups.has(k)) groups.set(k, { part: x.part!.trim(), items: [] })
    groups.get(k)!.items.push(x)
  }
  return [...groups.values()].filter(g => g.items.length > 0 || g.part === undefined && groups.size === 1)
}

/**
 * Parts only when they say something: a single part covering the whole recipe
 * (or one named like the dish) is no part at all.
 */
export function tidyParts<T extends { part?: string }>(items: T[], dishName?: string): T[] {
  const keys = new Set(items.map(x => partKey(x.part)))
  const one = keys.size === 1 && !keys.has('')
  return items.map(x => {
    const k = partKey(x.part)
    if (!k) return x.part === undefined ? x : { ...x, part: undefined }
    if (one || (dishName && k === partKey(dishName)) || /^ingredienser|^gör så/.test(k)) return { ...x, part: undefined }
    return x
  })
}

export interface PartSource {
  /** What the part is called after the swap (the other recipe's part, or its name). */
  name: string
  ingredients: Ingredient[]
  instructions: RecipeStep[]
  /** Portions the source's amounts are for. */
  portionsBase: number
}

/** A part of a dish (or the whole dish when `part` is empty) as something to put into another recipe. */
export function partSource(dish: Pick<Dish, 'name' | 'ingredients' | 'instructions'>, part?: string): PartSource {
  const k = partKey(part)
  const ingredients = dish.ingredients.filter(i => !k || partKey(i.part) === k)
  const instructions = (dish.instructions ?? []).filter(s => !k || partKey(s.part) === k)
  return {
    name: part ? part.trim() : dish.name,
    ingredients,
    instructions,
    portionsBase: ingredients[0]?.portionsBase || dish.ingredients[0]?.portionsBase || 4,
  }
}

/**
 * The dish with one part swapped for `source`: its ingredients and steps go,
 * the source's come in their place (amounts scaled to this recipe's portions).
 */
export function replacePart(dish: Dish, part: string, source: PartSource): Pick<Dish, 'ingredients' | 'instructions'> {
  const k = partKey(part)
  const base = dish.ingredients[0]?.portionsBase || 4
  const round = (n: number) => Math.round(n * 100) / 100
  const ingredients: Ingredient[] = source.ingredients.map(i => ({
    ...i, id: uuid(), amount: round(i.amount * base / (i.portionsBase || source.portionsBase || base)),
    portionsBase: base, part: source.name,
  }))
  const steps: RecipeStep[] = source.instructions.map(s => ({ ...s, id: uuid(), part: source.name }))
  return {
    ingredients: spliceAt(dish.ingredients, x => partKey(x.part) === k, ingredients),
    instructions: spliceAt(dish.instructions ?? [], x => partKey(x.part) === k, steps),
  }
}

/** The list without the matching items, with `add` where the first of them was (or at the end). */
function spliceAt<T>(list: T[], match: (x: T) => boolean, add: T[]): T[] {
  const at = list.findIndex(match)
  const rest = list.filter(x => !match(x))
  if (at < 0) return [...rest, ...add]
  const before = list.slice(0, at).filter(x => !match(x)).length
  return [...rest.slice(0, before), ...add, ...rest.slice(before)]
}

/** Parts of dishes whose name matches the search (for "Byt ut" and the library search). */
export function searchParts(dishes: Dish[], query: string): Array<{ dish: Dish; part: string }> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return dishes.flatMap(dish => partsOf(dish)
    .filter(part => part.toLowerCase().includes(q))
    .map(part => ({ dish, part })))
}

/** The name suggests the dish is made of several parts ("X med Y", "X och Y"). */
export function looksComposite(name: string): boolean {
  return /\s(med|och|&|samt)\s|,\s/i.test(name)
}

/**
 * Search by name or part: the dish matches when its name does, or one of its
 * parts does (then that part is returned, to show where the hit comes from).
 */
export function searchHit(dish: Pick<Dish, 'name' | 'ingredients' | 'instructions'>, query: string): { part?: string } | null {
  const q = query.trim().toLowerCase()
  if (!q || dish.name.toLowerCase().includes(q)) return {}
  const part = partsOf(dish).find(p => p.toLowerCase().includes(q))
  return part ? { part } : null
}
