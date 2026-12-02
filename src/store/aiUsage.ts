/**
 * Log of the app's AI use, saved in the data repo as ai-usage/YYYY-MM.json
 * (one record per line). Every Anthropic call is logged with its token
 * counts, and so is work answered from saved AI results instead of a call,
 * so we can see where AI money goes and what the saved results spare.
 *
 * Records wait in localStorage until autosave writes them. Saving reads the
 * month's file first and adds the new records, so two devices don't
 * overwrite each other's records.
 */
import { create } from 'zustand'
import { v4 as uuid } from 'uuid'
import { getFile, saveFile } from '../api/github'
import type { AiFeature, AiUsageRecord } from '../types'

const PENDING_KEY = 'mp_ai_usage_pending'

export const usagePath = (month: string) => `ai-usage/${month}.json`

interface UsageFile { version: 1; calls: AiUsageRecord[] }

function readPending(): AiUsageRecord[] {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_KEY) ?? '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export const useAiUsage = create<{ pending: AiUsageRecord[] }>(() => ({ pending: readPending() }))

useAiUsage.subscribe(s => {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(s.pending)) } catch { /* memory only */ }
})

export function recordAiUsage(r: Omit<AiUsageRecord, 'id' | 'at'>): void {
  const rec = { id: uuid(), at: new Date().toISOString(), ...r } as AiUsageRecord
  // Leave out empty fields to keep the file small.
  for (const k of Object.keys(rec) as Array<keyof AiUsageRecord>) {
    if (rec[k] === undefined || (rec[k] === 0 && (k === 'cacheWrite' || k === 'cacheRead'))) delete rec[k]
  }
  useAiUsage.setState(s => ({ pending: [...s.pending, rec] }))
}

/** One record per line, so the file reads well and diffs cleanly in git. */
function serialize(calls: AiUsageRecord[]): string {
  return `{\n  "version": 1,\n  "calls": [\n${calls.map(c => '    ' + JSON.stringify(c)).join(',\n')}\n  ]\n}\n`
}

function parse(content: string): AiUsageRecord[] {
  try {
    const data = JSON.parse(content) as Partial<UsageFile>
    return Array.isArray(data.calls) ? data.calls : []
  } catch {
    return []
  }
}

/** Write waiting records to their month's file. Throws if GitHub can't be reached; the records stay waiting. */
export async function flushAiUsage(): Promise<void> {
  const batch = useAiUsage.getState().pending
  if (batch.length === 0) return
  const byMonth = new Map<string, AiUsageRecord[]>()
  for (const r of batch) {
    const m = r.at.slice(0, 7)
    byMonth.set(m, [...(byMonth.get(m) ?? []), r])
  }
  for (const [month, recs] of byMonth) {
    const file = await getFile(usagePath(month))
    const existing = file ? parse(file.content) : []
    const have = new Set(existing.map(c => c.id))
    const calls = [...existing, ...recs.filter(r => !have.has(r.id))].sort((a, b) => a.at.localeCompare(b.at))
    await saveFile(usagePath(month), serialize(calls), file?.sha, `AI-användning ${month}`)
    const done = new Set(recs.map(r => r.id))
    useAiUsage.setState(s => ({ pending: s.pending.filter(p => !done.has(p.id)) }))
  }
}

/** A month's records: the saved file plus anything not written yet. */
export async function loadAiUsage(month: string): Promise<AiUsageRecord[]> {
  let saved: AiUsageRecord[] = []
  try {
    const file = await getFile(usagePath(month))
    if (file) saved = parse(file.content)
  } catch { /* show what's waiting locally */ }
  const have = new Set(saved.map(c => c.id))
  const waiting = useAiUsage.getState().pending.filter(p => p.at.startsWith(month) && !have.has(p.id))
  return [...saved, ...waiting]
}

// ── Cost estimate ─────────────────────────────────────────────────────────

/**
 * List prices in USD per million tokens, from
 * https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-02).
 * Haiku 5.5 is for prompts up to 100K tokens; the app's prompts stay below that.
 */
export const PRICES: Record<string, { input: number; output: number; write: number; read: number }> = {
  'claude-haiku-4-5': { input: 1, output: 5, write: 1.25, read: 0.1 },
  'claude-sonnet-4-6': { input: 3, output: 15, write: 3.75, read: 0.3 },
  'claude-opus-4-7': { input: 5, output: 25, write: 6.25, read: 0.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, write: 0.125, read: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, write: 2.5, read: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, write: 5, read: 0.2 },
}

/** Estimated cost in USD, or null for a model without a known price. */
export function estimateCost(r: AiUsageRecord): number | null {
  if (r.saved || !r.model) return 0
  const p = PRICES[r.model]
  if (!p) return null
  return ((r.input ?? 0) * p.input + (r.output ?? 0) * p.output
    + (r.cacheWrite ?? 0) * p.write + (r.cacheRead ?? 0) * p.read) / 1_000_000
}

export interface FeatureSummary {
  feature: AiFeature
  calls: number
  /** Rows or items the calls covered. */
  items: number
  failed: number
  /** Items answered from saved AI results. */
  saved: number
  input: number
  output: number
  cost: number
  /** Some calls used a model without a known price. */
  costUnknown: boolean
}

export function summarize(records: AiUsageRecord[]): FeatureSummary[] {
  const map = new Map<AiFeature, FeatureSummary>()
  for (const r of records) {
    const s = map.get(r.feature) ?? { feature: r.feature, calls: 0, items: 0, failed: 0, saved: 0, input: 0, output: 0, cost: 0, costUnknown: false }
    if (r.saved) s.saved += r.items ?? 1
    else {
      s.calls++
      s.items += r.items ?? 1
      if (r.error) s.failed++
      s.input += (r.input ?? 0) + (r.cacheWrite ?? 0) + (r.cacheRead ?? 0)
      s.output += r.output ?? 0
      const c = estimateCost(r)
      if (c == null) s.costUnknown = true
      else s.cost += c
    }
    map.set(r.feature, s)
  }
  return [...map.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls)
}
