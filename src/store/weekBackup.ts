/**
 * Keeps week changes that haven't reached GitHub yet in the browser, so
 * reloading or closing the page before the autosave is done doesn't lose them.
 */
import type { WeekPlan } from '../types'
import { migrateWeek } from '../utils/weekUtils'
import { useWeekStore } from './weekStore'

const KEY = 'matplanering_unsaved_weeks'

/** `sha` is the saved version the changes were made on (undefined: a new week). */
type Backup = Record<string, { plan: WeekPlan; sha?: string }>

function read(): Backup {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Backup
  } catch {
    return {}
  }
}

/** Left by the previous page load, waiting for their week to be loaded. */
const leftover = read()

let started = false

export function startWeekBackup() {
  if (started) return
  started = true
  useWeekStore.subscribe((s, prev) => {
    if (s.dirtyWeeks === prev.dirtyWeeks && s.weeks === prev.weeks) return
    if (s.dirtyWeeks.size === 0 && prev.dirtyWeeks.size === 0) return
    write()
  })
}

function write() {
  const { weeks, shas, dirtyWeeks } = useWeekStore.getState()
  const backup: Backup = { ...leftover }
  for (const id of dirtyWeeks) if (weeks[id]) backup[id] = { plan: weeks[id], sha: shas[id] }
  try {
    if (Object.keys(backup).length === 0) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify(backup))
  } catch {
    // Storage full or blocked: the autosave still runs.
  }
}

/**
 * Call when a week has just been loaded from GitHub (sha undefined: it has no
 * file yet). Puts unsaved changes back, and the autosave picks them up. If the
 * week was saved from elsewhere since, that version wins.
 */
export function restoreUnsavedWeek(weekId: string, sha: string | undefined) {
  const saved = leftover[weekId]
  if (!saved) return
  delete leftover[weekId]
  if (saved.sha === sha) {
    useWeekStore.setState((s) => ({
      weeks: { ...s.weeks, [weekId]: migrateWeek(saved.plan) },
      dirtyWeeks: new Set([...s.dirtyWeeks, weekId]),
    }))
  }
  write()
}
