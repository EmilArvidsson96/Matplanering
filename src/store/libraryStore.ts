import { create } from 'zustand'
import { v4 as uuid } from 'uuid'
import type { Dish } from '../types'
import { record } from './undoStore'
import { contentOf, sameContent } from '../utils/recipeTransfer'

interface LibraryStore {
  dishes: Dish[]
  sha: string | undefined
  isDirty: boolean
  /** Bumped on every local change, so a save can tell if edits arrived while it ran. */
  revision: number
  load: (dishes: Dish[], sha: string | undefined) => void
  seed: (dishes: Dish[]) => void
  addDish: (dish: Omit<Dish, 'id' | 'cookingHistory'>) => string
  updateDish: (id: string, patch: Partial<Dish>) => void
  deleteDish: (id: string) => void
  /** Add and replace several dishes at once, as one step to undo. */
  importDishes: (added: Dish[], updated: Dish[]) => void
  /** Mark saved. If `revision` is given and the library changed since, it stays dirty. */
  markClean: (sha: string | undefined, revision?: number) => void
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  dishes: [],
  sha: undefined,
  isDirty: false,
  revision: 0,

  load: (dishes, sha) => set({ dishes, sha, isDirty: false }),

  seed: (dishes) => set((s) => ({ dishes, sha: undefined, isDirty: true, revision: s.revision + 1 })),

  addDish: (dish) => {
    const id = uuid()
    set((s) => ({
      dishes: [...s.dishes, { ...dish, id, cookingHistory: [] }],
      isDirty: true,
      revision: s.revision + 1,
    }))
    return id
  },

  updateDish: (id, patch) =>
    set((s) => ({
      dishes: s.dishes.map((d) => (d.id === id ? { ...d, ...patch } : d)),
      isDirty: true,
      revision: s.revision + 1,
    })),

  deleteDish: (id) =>
    set((s) => ({
      dishes: s.dishes.filter((d) => d.id !== id),
      isDirty: true,
      revision: s.revision + 1,
    })),

  importDishes: (added, updated) => {
    const before = get().dishes
    const put = (change: (dishes: Dish[]) => Dish[]) =>
      set((s) => ({ dishes: change(s.dishes), isDirty: true, revision: s.revision + 1 }))
    // Only the recipe itself is swapped: a picture found meanwhile stays.
    const swap = (from: Dish[], to: Dish[]) => (dishes: Dish[]) => dishes.map((d) => {
      const i = from.findIndex((f) => f.id === d.id)
      // Edited since: that edit is worth more than the undo.
      return i >= 0 && sameContent(d, from[i]) ? { ...d, ...contentOf(to[i]) } : d
    })
    const previous = updated.map((u) => before.find((d) => d.id === u.id)!)
    put((dishes) => [...swap(previous, updated)(dishes), ...added])
    record(
      () => put((dishes) => swap(updated, previous)(dishes)
        .filter((d) => !added.some((a) => a.id === d.id && sameContent(a, d)))),
      () => put((dishes) => [
        ...swap(previous, updated)(dishes),
        ...added.filter((a) => !dishes.some((d) => d.id === a.id)),
      ]),
    )
  },

  markClean: (sha, revision) =>
    set((s) => ({ sha, isDirty: revision !== undefined && s.revision !== revision })),
}))

if (typeof window !== 'undefined') {
  ;(window as any).__libraryStore = useLibraryStore
}
