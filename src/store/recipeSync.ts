/**
 * Keeps the shopping list in step with the recipes. The list already follows
 * the week's meals (weekStore.mutateActive); this covers the other direction:
 * a recipe in the library changes (ingredients edited, fetched from its link,
 * the library loaded or synced from another device) and the weeks that cook it
 * get their rows updated, with no "Uppdatera från recept" to remember.
 */
import type { Dish } from '../types'
import { useLibraryStore } from './libraryStore'
import { useWeekStore } from './weekStore'
import { currentWeekId } from '../utils/weekUtils'

/** Past weeks keep their lists: they've been shopped for. */
export const isShoppable = (weekId: string) => weekId >= currentWeekId()

/** What about a recipe changes what to buy. */
const buyKey = (d: Dish) => JSON.stringify(d.ingredients.map(i => [i.name, i.amount, i.unit, i.portionsBase, i.category]))

let started = false

export function startRecipeSync() {
  if (started) return
  started = true
  let keys = new Map(useLibraryStore.getState().dishes.map(d => [d.id, buyKey(d)]))

  useLibraryStore.subscribe((state, prev) => {
    if (state.dishes === prev.dishes) return
    const next = new Map(state.dishes.map(d => [d.id, buyKey(d)]))
    const changed = new Set<string>()
    for (const [id, key] of next) if (keys.get(id) !== key) changed.add(id)
    for (const id of keys.keys()) if (!next.has(id)) changed.add(id)
    keys = next
    if (changed.size === 0) return

    // Every loaded week from this one on that cooks one of them (a week loaded later is synced as it loads).
    const { weeks, refreshShopping } = useWeekStore.getState()
    for (const [weekId, week] of Object.entries(weeks)) {
      if (isShoppable(weekId) && week.meals.some(m => m.components.some(c => c.dishId && changed.has(c.dishId)))) refreshShopping(weekId)
    }
  })
}
