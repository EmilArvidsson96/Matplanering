import { useMemo } from 'react'
import { create } from 'zustand'
import { APP_INFO, RECENT_DAYS } from '../data/appInfo'

/**
 * "Nytt i appen": whether the changelog page is open, and what this device has
 * already seen. Seen is per device (localStorage), not synced: everyone in the
 * household should get the prompt on their own phone.
 */

/** Date of the newest change the user has seen (opened the page or dismissed the prompt). */
const SEEN_KEY = 'matplanering_changes_seen'

function readSeen(): string | null {
  try { return localStorage.getItem(SEEN_KEY) } catch { return null }
}

interface WhatsNewState {
  seenAt: string | null
  open: boolean
  openChangelog: () => void
  closeChangelog: () => void
  markSeen: () => void
}

export const useWhatsNewStore = create<WhatsNewState>(set => ({
  seenAt: readSeen(),
  open: false,
  openChangelog: () => set({ open: true }),
  closeChangelog: () => set({ open: false }),
  markSeen: () => {
    const newest = APP_INFO.changes[0]?.date
    if (!newest) return
    try { localStorage.setItem(SEEN_KEY, newest) } catch { /* private mode: prompt again next time */ }
    set({ seenAt: newest })
  },
}))

const DAY_MS = 24 * 60 * 60 * 1000

/** True when `date` is after what the user had seen as of `seenAt` (nothing seen → everything is new). */
export function isUnseen(date: string, seenAt: string | null): boolean {
  return !seenAt || Date.parse(date) > Date.parse(seenAt)
}

/** Changes from the last RECENT_DAYS days, and the ones among them not seen yet on this device. */
export function useRecentChanges() {
  const seenAt = useWhatsNewStore(s => s.seenAt)
  return useMemo(() => {
    const cutoff = Date.now() - RECENT_DAYS * DAY_MS
    const recent = APP_INFO.changes.filter(c => Date.parse(c.date) >= cutoff)
    const unseen = recent.filter(c => isUnseen(c.date, seenAt))
    return { recent, unseen }
  }, [seenAt])
}
