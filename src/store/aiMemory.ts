/**
 * The AI's earlier product choices, per store and ingredient, saved in the
 * data repo as ai-memory.json. The store jobs reuse a choice instead of
 * asking the AI again while it still holds:
 *  - same prompt version, model and household rules (the `rules` signature),
 *  - not older than MAX_AGE_DAYS,
 *  - the product is still among the store's hits, and
 *  - when the AI skipped the row or picked a product that breaks a rule,
 *    no new candidate has turned up since that it didn't get to see, and
 *  - the household didn't change it when it sent a basket (see outcomes below).
 * The key is the ingredient plus its details ("laktosfri", "ekologisk"),
 * since the AI follows the details when it picks, and rows the household
 * asked for get their own key (see recallMatch).
 *
 * The household's own choices (settings.*ProductPreferences) always come
 * first; this only replaces the AI call for rows without one.
 * "Hämta om alla" asks the AI again and overwrites what is saved here.
 *
 * The file also keeps whether the household kept each AI decision when it
 * sent the basket to the store (`outcomes`), which decides how often each
 * model gets to pick (utils/modelTest.ts).
 */
import { create } from 'zustand'
import { getFile, saveFile } from '../api/github'
import { ingredientKey } from '../utils/productMatch'
import type { AiDecision, AiOutcome, AiProductMemory, ShopId } from '../types'
import type { ModelRecord } from '../utils/modelTest'

const PATH = 'ai-memory.json'
const MAX_AGE_DAYS = 120
/** Outcomes older than this no longer count, so the model test follows newer results. */
const OUTCOME_DAYS = 180

type Products = Partial<Record<ShopId, Record<string, AiProductMemory>>>
type Outcomes = Record<string, AiOutcome>
interface MemoryFile { version: 1; products?: Products; outcomes?: Outcomes }

interface AiMemoryState {
  products: Products
  /** Per AI decision id. */
  outcomes: Outcomes
  sha: string | undefined
  loaded: boolean
  /** Bumped on every change; saving only marks clean if nothing changed meanwhile. */
  revision: number
  savedRevision: number
}

export const useAiMemory = create<AiMemoryState>(() => ({
  products: {},
  outcomes: {},
  sha: undefined,
  loaded: false,
  revision: 0,
  savedRevision: 0,
}))

let loading: Promise<void> | null = null

/** Load ai-memory.json once. Never throws: without it the jobs just ask the AI. */
export function loadAiMemory(): Promise<void> {
  loading ??= (async () => {
    try {
      const file = await getFile(PATH)
      if (file) {
        const data = JSON.parse(file.content) as MemoryFile
        useAiMemory.setState(s => ({
          products: merge(data.products ?? {}, s.products),
          outcomes: mergeOutcomes(data.outcomes ?? {}, s.outcomes),
          sha: file.sha,
        }))
      }
    } catch (e) {
      console.warn('Kunde inte läsa ai-memory.json', e)
    } finally {
      useAiMemory.setState({ loaded: true })
    }
  })()
  return loading
}

/** Newest choice per store and ingredient wins. */
function merge(a: Products, b: Products): Products {
  const out: Products = {}
  for (const shop of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<ShopId>) {
    const x = a[shop] ?? {}
    const y = b[shop] ?? {}
    const m: Record<string, AiProductMemory> = { ...x }
    for (const [k, v] of Object.entries(y)) if (!m[k] || v.at >= m[k].at) m[k] = v
    out[shop] = m
  }
  return out
}

/** One outcome per decision, and once changed it stays changed; old ones are dropped. */
function mergeOutcomes(a: Outcomes, b: Outcomes): Outcomes {
  const out: Outcomes = {}
  for (const [k, v] of [...Object.entries(a), ...Object.entries(b)]) {
    if (ageDays(v.at) <= OUTCOME_DAYS && keepNew(out[k], v)) out[k] = v
  }
  return out
}

function keepNew(old: AiOutcome | undefined, next: AiOutcome): boolean {
  return !old || (old.ok && !next.ok) || (old.ok === next.ok && next.at >= old.at)
}

function ageDays(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 86_400_000
}

type Row = { name: string; details?: string[] }

/** Ingredient plus its details, since the AI's pick depends on both; "köp" marks a row the household asked for. */
function memoryKey(item: Row, isWanted: boolean): string {
  const key = ingredientKey(item.name)
  const details = [...new Set((item.details ?? []).map(d => d.trim().toLowerCase()).filter(Boolean))].sort()
  if (!key) return ''
  return [key, ...(details.length ? [details.join(', ')] : []), ...(isWanted ? ['köp'] : [])].join(' | ')
}

/**
 * The AI's earlier choice for this row, if it was made under the same rules
 * and isn't too old. The AI always picks a product for a row the household
 * asked for ("wanted") when one fits, but may skip the same ingredient when a
 * recipe added it. So the two are saved apart: a wanted row uses its own
 * answer, or else a product picked for the recipe row, never a skip.
 */
export function recallMatch(shop: ShopId, item: Row, rules: string, isWanted: boolean): AiProductMemory | null {
  const { products, outcomes } = useAiMemory.getState()
  const saved = products[shop] ?? {}
  // A choice the household changed when it sent the basket is asked again.
  const usable = (m: AiProductMemory | undefined) => !!m && m.rules === rules && ageDays(m.at) <= MAX_AGE_DAYS
    && !(m.id && outcomes[m.id]?.ok === false)
  const own = saved[memoryKey(item, isWanted)]
  if (usable(own)) return own
  const other = isWanted ? saved[memoryKey(item, false)] : undefined
  return usable(other) && other!.productId != null ? other! : null
}

export function rememberMatch(shop: ShopId, item: Row, isWanted: boolean, m: AiProductMemory): void {
  const key = memoryKey(item, isWanted)
  if (!key) return
  useAiMemory.setState(s => ({
    products: { ...s.products, [shop]: { ...s.products[shop], [key]: m } },
    revision: s.revision + 1,
  }))
}

/** The AI decision a saved choice stands for, carried onto a row that reuses it. */
export function decisionOf(m: AiProductMemory, productId: number | string | null): AiDecision | undefined {
  return m.id && m.model ? { id: m.id, model: m.model, productId } : undefined
}

/**
 * When the household sends a basket to a store: for every row the AI decided
 * (left as it was, or changed by hand since), note whether the AI's pick was
 * kept. Rows without an AI decision (the household's earlier choices, matches
 * from another store) don't count.
 */
export function recordOutcomes(shop: ShopId, rows: Array<{
  ai?: AiDecision; source?: string; include: boolean; product: { productId: number | string } | null
} | undefined>): void {
  const at = new Date().toISOString()
  const found: Outcomes = {}
  for (const s of rows) {
    const d = s?.ai
    if (!s || !d || (s.source !== 'ai' && s.source !== 'manual')) continue
    const bought = s.include && s.product ? s.product.productId : null
    const ok = d.productId == null ? bought == null : bought === d.productId || (d.altId != null && bought === d.altId)
    found[d.id] = { model: d.model, store: shop, ok, at }
  }
  if (Object.keys(found).length === 0) return
  useAiMemory.setState(s => ({ outcomes: mergeOutcomes(s.outcomes, found), revision: s.revision + 1 }))
}

/** Kept and changed AI decisions per model, from the last OUTCOME_DAYS. */
export function modelRecord(outcomes: Outcomes = useAiMemory.getState().outcomes): ModelRecord {
  const rec: ModelRecord = {}
  for (const o of Object.values(outcomes)) {
    if (ageDays(o.at) > OUTCOME_DAYS) continue
    const r = rec[o.model] ??= { ok: 0, bad: 0 }
    if (o.ok) r.ok++
    else r.bad++
  }
  return rec
}

export const aiMemoryDirty = (s: AiMemoryState) => s.revision !== s.savedRevision

/** Save to the data repo, merged with what another device may have saved meanwhile. */
export async function saveAiMemory(): Promise<void> {
  const s = useAiMemory.getState()
  if (!aiMemoryDirty(s)) return
  const revision = s.revision
  const file = await getFile(PATH)
  let remote: MemoryFile = { version: 1 }
  if (file) {
    try { remote = JSON.parse(file.content) as MemoryFile } catch { /* overwrite a broken file */ }
  }
  const products = merge(remote.products ?? {}, useAiMemory.getState().products)
  const outcomes = mergeOutcomes(remote.outcomes ?? {}, useAiMemory.getState().outcomes)
  const data: MemoryFile = { version: 1, products, outcomes }
  const sha = await saveFile(PATH, JSON.stringify(data, null, 1), file?.sha, 'Sparade AI-val')
  useAiMemory.setState(st => ({
    // Keep changes made while saving; they are saved next round.
    products: merge(products, st.products),
    outcomes: mergeOutcomes(outcomes, st.outcomes),
    sha,
    savedRevision: revision,
  }))
}

/** Packs for a new need, scaled from what the AI chose last time (used when pack sizes can't be compared). */
export function rememberedPacks(m: AiProductMemory, amount: string, unit: string): number {
  const before = Number(String(m.amount).replace(',', '.'))
  const now = Number(String(amount).replace(',', '.'))
  if (m.unit.trim().toLowerCase() === unit.trim().toLowerCase() && before > 0 && now > 0) {
    return Math.max(1, Math.ceil((m.quantity * now) / before - 0.1))
  }
  return Math.max(1, m.quantity)
}
