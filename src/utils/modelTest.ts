/**
 * Which model picks products when the product-matching model is set to
 * "Automatiskt". Every call draws a plausible keep rate for each model from
 * its record so far (Thompson sampling), takes off a price allowance, and goes
 * to the model with the highest score:
 *
 *   score = drawn keep rate − PRICE_WEIGHT × log2(cost per row ÷ cheapest cost per row)
 *
 * A model that costs twice as much has to have its picks kept PRICE_WEIGHT
 * (2 percentage points) more often to come out ahead, so the cheapest model
 * is preferred until a dearer one is clearly better. With few results the
 * draws spread wide and every model gets tried; as results come in they
 * narrow, and the calls settle on the model with the best balance of kept
 * picks and price. Models that are about even share the calls. Results older
 * than 180 days stop counting (aiMemory.ts), so the balance follows changes.
 */
import { PRICES } from '../store/aiUsage'

/** The models tried, cheapest first. */
export const MATCH_TEST_MODELS = ['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6'] as const

/** Keep-rate points a model must gain for each doubling of its price. */
export const PRICE_WEIGHT = 0.02

export const MODEL_LABEL: Record<string, string> = {
  'claude-haiku-4-5': 'Haiku 4.5',
  'claude-haiku-5-5': 'Haiku 5.5',
  'claude-sonnet-4-6': 'Sonnet 4.6',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-opus-4-7': 'Opus 4.7',
}

/**
 * Tokens to match one row: about 200 in (its share of the prompt and its
 * candidates) and 40 out, counted the way Haiku 4.5 and Sonnet 4.6 count.
 * Only the ratios between models matter here.
 */
const ROW_TOKENS = { input: 200, output: 40 }
/** The newer tokenizer counts about 30 % more tokens for the same text. */
const TOKEN_FACTOR: Record<string, number> = { 'claude-haiku-5-5': 1.3, 'claude-sonnet-5-5': 1.3, 'claude-opus-4-7': 1.3 }

/** Estimated USD to match one row, from list prices. */
export function costPerRow(model: string): number | null {
  const p = PRICES[model]
  if (!p) return null
  return (TOKEN_FACTOR[model] ?? 1) * (ROW_TOKENS.input * p.input + ROW_TOKENS.output * p.output) / 1_000_000
}

/** Kept and changed AI picks per model. */
export type ModelRecord = Record<string, { ok: number; bad: number }>

function normal(): number {
  let u = 0
  while (u === 0) u = Math.random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random())
}

/** Gamma(k, 1) for k ≥ 1 (Marsaglia–Tsang). */
function gamma(k: number): number {
  const d = k - 1 / 3
  const c = 1 / Math.sqrt(9 * d)
  for (;;) {
    let x: number, v: number
    do { x = normal(); v = 1 + c * x } while (v <= 0)
    v = v * v * v
    const u = Math.random()
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v
  }
}

/** A draw from Beta(a, b), a and b ≥ 1. */
function beta(a: number, b: number): number {
  const x = gamma(a)
  return x / (x + gamma(b))
}

/** The price allowance each model starts behind with (0 for the cheapest). */
export function pricePenalties(models: readonly string[] = MATCH_TEST_MODELS): Record<string, number> {
  const costs = models.map(m => costPerRow(m))
  const cheapest = Math.min(...costs.filter((c): c is number => c != null))
  return Object.fromEntries(models.map((m, i) => [m, PRICE_WEIGHT * Math.log2((costs[i] ?? cheapest) / cheapest)]))
}

/** The model for the next call. */
export function pickModel(record: ModelRecord, models: readonly string[] = MATCH_TEST_MODELS): string {
  const penalty = pricePenalties(models)
  let best = models[0], top = -Infinity
  for (const m of models) {
    const r = record[m] ?? { ok: 0, bad: 0 }
    const score = beta(1 + r.ok, 1 + r.bad) - penalty[m]
    if (score > top) { top = score; best = m }
  }
  return best
}

/** About how often each model gets the next call, from many simulated picks. */
export function modelShares(record: ModelRecord, models: readonly string[] = MATCH_TEST_MODELS, rounds = 4000): Record<string, number> {
  const wins: Record<string, number> = Object.fromEntries(models.map(m => [m, 0]))
  for (let i = 0; i < rounds; i++) wins[pickModel(record, models)]++
  return Object.fromEntries(models.map(m => [m, wins[m] / rounds]))
}
