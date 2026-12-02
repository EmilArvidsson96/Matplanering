import { useEffect } from 'react'
import { useLibraryStore } from '../store/libraryStore'
import { needsAutoImage, pickDishImage, toAutoImage } from '../utils/dishImage'

let running = false

const GAP_MS = 1500
const OUTAGE_PAUSE_MS = 10_000
const MAX_OUTAGES = 4
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * Finds pictures for dishes without one, in the background, one dish at a
 * time. Results are saved on the dish (and synced like any other edit), so
 * each dish is only searched once — again only if its name or link changes.
 */
export function useAutoDishImages(enabled: boolean) {
  const dishes = useLibraryStore(s => s.dishes)
  const pending = enabled && dishes.some(d => needsAutoImage(d))

  useEffect(() => {
    if (!pending || running) return
    // Runs to completion (App never unmounts); it re-reads the library each
    // round, so dishes added meanwhile are picked up too.
    running = true
    ;(async () => {
      const tried = new Set<string>()
      let outages = 0
      try {
        while (true) {
          const dish = useLibraryStore.getState().dishes.find(d => needsAutoImage(d) && !tried.has(d.id))
          if (!dish) break
          tried.add(dish.id)
          let pick
          try {
            pick = await pickDishImage(dish)
            outages = 0
          } catch {
            // Search unavailable (offline, proxy down, Bing throttling): save
            // nothing so the dish is tried again; back off, and give up for
            // this session after a few in a row.
            if (++outages >= MAX_OUTAGES) break
            await sleep(OUTAGE_PAUSE_MS * outages)
            continue
          }
          // The dish may have been edited or deleted while we searched.
          const now = useLibraryStore.getState().dishes.find(d => d.id === dish.id)
          if (!now || now.name !== dish.name || now.recipeUrl !== dish.recipeUrl || now.imageUrl?.trim()) continue
          useLibraryStore.getState().updateDish(dish.id, { autoImage: toAutoImage(dish, pick) })
          // Unhurried, so Bing doesn't start refusing the proxy.
          await sleep(GAP_MS)
        }
      } finally {
        running = false
      }
    })()
  }, [pending])
}
