/** Helpers for turning shopping-list rows into store products. */

import type { ProductPreference, ShoppingItem } from '../types'
import seed from '../data/mathemSeed.json'

/**
 * Stable key for an ingredient across recipes: lowercase, without
 * preparation notes ("fast potatis, i små tärningar" → "fast potatis"),
 * parentheses or leading approximate amounts ("ca 100 g rotselleri").
 */
const PREP_NOTE = /\b(tärn|hack|skiva|skivad|pressad|riven|rivna|strimla|skala|skalad|bitar|klyftor|rumsvarm|mjuk|smält|kokt|delad|finhack|grovhack|i små|till |kan uteslutas|valfri|gärna|eller)/

export function ingredientKey(name: string): string {
  const [head, ...rest] = name
    .toLowerCase()
    .normalize('NFD').replace(/[\u0301]/g, '').normalize('NFC')   // filé → file, keep å/ä/ö
    .replace(/\(.*?\)/g, ' ')
    .split(/(?<!\d),|,(?!\d)/)
  // Keep qualifiers after a comma ("riven ost, texmex"), drop preparation notes.
  const qualifiers = rest.map(p => p.trim()).filter(p => p && !PREP_NOTE.test(p))
  return [head.split('/')[0], ...qualifiers].join(' ')
    .replace(/^\s*(ca|cirka|ungefär)?\s*[\d.,/]+\s*(g|kg|ml|cl|dl|l|st|msk|tsk|krm)?\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Words that describe how the ingredient is prepared or how it should be,
// never which product to buy. Words that DO pick a product are kept on
// purpose: riven ost, krossade/skalade tomater, kokt skinka, rostad lök,
// rökt paprikapulver, mald kanel, torkad oregano, fryst majs.
const PREP_WORDS = [
  // "hackade/tärnade tomater" is the canned product, so those stay.
  '(fin|grov|små|smått?)?hacka[dt]e?(?! tomater\\b)', '(fin|grov)?skur(en|na|et)', 'skiva[dt]e?', 'tärna[dt]e?(?! tomater\\b)',
  'strimla[dt]e?', '(ny)?pressa[dt]e?', 'dela[dt]e?', 'halvera[dt]e?', 'klyftad?e?', 'urkärna[dt]e?',
  'sköljd?a?', 'avrunn(en|na|et)', 'skala[dt]e?(?= (lök|vitlök|morötter|morot|potatis|ingefära|gurka|äpple|äpplen|päron|mango|avokado)\\b)',
  'rensa[dt]e?', 'putsa[dt]e?', 'tvätta[dt]e?', 'ansa[dt]e?', 'mosa[dt]e?', 'kärnfria?',
  'rumsvarm[at]?', 'mjuk[at]?', 'smält[at]?', 'kall[at]?', 'kallt', 'ljummen', 'ljummet', 'ljumma', 'varm[at]?', 'kokande', 'iskall[at]?',
  'nymal(en|et|na)', 'nymald[at]?', 'nyriv(en|et|na)', 'nypressa[dt]e?', 'nyskördade?',
  'mogen', 'mogna', 'moget', 'stor[at]?', 'liten', 'litet', 'små', 'medelstor[at]?', 'grovt', 'fint', 'tunt', 'tunna',
  'ekologisk[at]?', 'eko', 'svensk[at]?',
]
const PREP_RE = new RegExp(`(^|\\s)(${PREP_WORDS.join('|')})(?=\\s|$)`, 'g')
// "Färsk" is the default in the store (herbs, chili, ingefära) and only hurts
// search ("färsk koriander" → "färsk mjölk"), except where it names another product.
const FRESH_RE = /(^|\s)färsk[at]?\s+(?!(pasta|lasagne|gnocchi|tortellini|ravioli|potatis|jäst|lax|torsk|fisk|kyckling)\b)/g
// Grated (riven) only picks a product for cheese: "riven ost", but "riven ingefära" → "ingefära".
const GRATED_RE = /(^|\s)(fin|grov|ny)?riv(en|et|na)\s+(?!\S*(ost|parmesan|mozzarella|cheddar|pecorino|grana|västerbotten)\b)/g
// Counting words in front of the thing: "2 kvistar timjan", "klyftor vitlök", "en näve spenat".
const LEADING_MEASURE = /^((en|ett|ca|cirka|ungefär|några|lite|\d+([.,/]\d+)?)\s+)*(kvist(ar)?|knippe(n)?|kruk(a|or)|klyft(a|or)|burk(ar)?|paket|förp\.?|bit(ar)?|skiv(a|or)|nyp(a|or)|näv(e|ar)|blad|stjälk(ar)?|stj\.?)\s+(av\s+)?/
// Trailing use notes: "olja till stekning", "smör att steka i", "salt efter smak".
const TRAILING_NOTE = /\s+(till|att|för|efter|som|på|i\s+(bitar|skivor|tärningar|klyftor|strimlor))\s.*$|\s+(efter smak|till servering|till garnering)$/
// Herb leaves are sold as the herb: "basilikablad" → "basilika".
const HERB_LEAVES = /\b(basilika|mynta|koriander|persilja|salvia|dragon|timjan|rosmarin|oregano|dill)(blad(en)?|kvistar)\b/g
// Comma notes that are about the part or the cut, not the product: "citron, saften", "kyckling, i strimlor".
const NOTE_PART = /^((ca|cirka)\s+)?[\d.,/]+(\s*\S+)?$|^(i |till |att |för |ca |cirka |gärna|helst|valfri|ev\.?\s|eventuellt|saft(en)?$|skal(et)?$|rivet skal|zest|juice$|urkärnad|utan )/
const LEADING_AMOUNT = /^\s*(ca|cirka|ungefär)?\s*[\d.,/]+\s*(g|kg|ml|cl|dl|l|st|msk|tsk|krm)?\s+/

function stripPrep(part: string): string {
  let s = part.replace(LEADING_AMOUNT, '').replace(/vitlöksklyft(a|or)/g, 'vitlök')
  for (let i = 0; i < 3; i++) {
    const before = s
    s = s
      .replace(LEADING_MEASURE, '')
      .replace(TRAILING_NOTE, '')
      .replace(HERB_LEAVES, '$1')
      .replace(FRESH_RE, '$1')
      .replace(GRATED_RE, '$1')
      .replace(PREP_RE, '$1')
      .replace(/\s(och|samt)\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (s === before) break
  }
  return s
}

/**
 * The ingredient as you'd write it on a shopping list: no amounts,
 * preparation, temperature or serving notes. "färsk hackad koriander" →
 * "koriander", "2 klyftor pressad vitlök" → "vitlök", "riven ost" stays.
 * Idempotent, so it's safe on names that were already simplified.
 */
export function shoppingName(name: string): string {
  const [head, ...rest] = name.trim().toLowerCase().replace(/\(.*?\)/g, ' ').split(/(?<!\d),|,(?!\d)/)
  const main = stripPrep(head.replace(LEADING_AMOUNT, '').split('/')[0].split(/\s+eller\s+/)[0])
  // Keep qualifiers after a comma that pick a product ("riven ost, texmex"), drop the rest.
  const qualifiers = rest.map(p => p.trim())
    .filter(p => p && !PREP_NOTE.test(p) && !NOTE_PART.test(p))
    .map(stripPrep).filter(Boolean)
  const s = [main, ...qualifiers].join(' ').trim()
  if (!s) return name.trim()
  // Keep the original casing when nothing changed, so a hand-typed row looks as typed.
  return s === name.trim().toLowerCase() ? name.trim() : s
}

/** Rows with the same key are the same thing to buy ("Färsk koriander" = "koriander, hackad"). */
export function listKey(name: string): string {
  return ingredientKey(shoppingName(name))
}

/** The details to keep for a text that was simplified to `simple` (none when nothing was lost). */
export function detailsFor(text: string, simple: string): string[] {
  const t = text.trim()
  return t && t.toLowerCase() !== simple.trim().toLowerCase() ? [t] : []
}

/** Union of details, in order, without case-duplicates or texts equal to the name. */
export function mergeDetails(name: string, ...lists: Array<string[] | undefined>): string[] | undefined {
  const seen = new Set([name.trim().toLowerCase()])
  const out: string[] = []
  for (const d of lists.flatMap(l => l ?? [])) {
    const k = d.trim().toLowerCase()
    if (k && !seen.has(k)) { seen.add(k); out.push(d.trim()) }
  }
  return out.length ? out : undefined
}

/** A search query for the store: the ingredient in its simplest form. */
export function searchQuery(name: string): string {
  return shoppingName(name).toLowerCase() || name
}

/** Rows that are not something you buy (leftover text from recipe imports, water). */
export function isNotAProduct(name: string, amount: string, unit: string): boolean {
  const n = name.trim().toLowerCase()
  if (/^(kall |varmt |kokande )?(vatten|kranvatten)$/.test(n)) return true
  if (n.split(/\s+/).length > 7) return true          // a sentence, not an ingredient
  if (/\btillagad|\btillagat|\brester\b/.test(n)) return true
  return !amount && !unit && /^(av|till|och|med)\b/.test(n)
}

/**
 * The user typed the row in (on its own or merged into a recipe row, `manual`)
 * or answered "Köp": it's meant to be bought, never skipped as "finns hemma".
 */
export function wanted(item: Pick<ShoppingItem, 'isAutoAdded' | 'manual' | 'homeAnswer'>): boolean {
  return !item.isAutoAdded || !!item.manual || item.homeAnswer === 'buy'
}

const SEED: Record<string, ProductPreference> = Object.fromEntries(
  seed.choices.map(c => [ingredientKey(c.ingredient), {
    store: 'mathem' as const,
    productId: c.productId,
    name: c.name,
    packSize: c.packSize,
    chosenAt: seed.chosenAt,
    timesChosen: 1,
  }]),
)

/**
 * The household's earlier choice for this ingredient: exact key first, then
 * the longest stored key contained in this name (so "fast potatis" covers
 * "fast potatis, i små tärningar"). Learned preferences win over the seed.
 */
export function findPreference(
  name: string,
  learned: Record<string, ProductPreference> | undefined,
  useMathemSeed = true,
): ProductPreference | null {
  const key = ingredientKey(name)
  for (const source of useMathemSeed ? [learned ?? {}, SEED] : [learned ?? {}]) {
    if (source[key]) return source[key]
    const contained = Object.keys(source)
      .filter(k => k.length >= 3 && new RegExp(`(^|\\s)${escapeRe(k)}(\\s|$)`).test(key))
      .sort((a, b) => b.length - a.length)[0]
    if (contained) return source[contained]
  }
  return null
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── Quantity estimation ────────────────────────────────────────────────────

const TO_BASE: Record<string, [number, 'mass' | 'vol' | 'count']> = {
  g: [1, 'mass'], kg: [1000, 'mass'],
  ml: [1, 'vol'], cl: [10, 'vol'], dl: [100, 'vol'], l: [1000, 'vol'],
  msk: [15, 'vol'], tsk: [5, 'vol'], krm: [1, 'vol'],
  st: [1, 'count'], 'p': [1, 'count'],
}

function parseAmount(n: string): number {
  return Number(n.replace(',', '.'))
}

/** Pack size from the store's text ("Sverige, 900 g", "3x28g", "1,5 l", "0,5 L", "12 st"). */
export function parsePack(packSize: string): { qty: number; kind: 'mass' | 'vol' | 'count' } | null {
  const multi = packSize.match(/(\d+)\s*x\s*(\d+(?:[.,]\d+)?)\s*(kg|g|l|dl|cl|ml)\b/i)
  if (multi) {
    const [f, kind] = TO_BASE[multi[3].toLowerCase()]
    return { qty: Number(multi[1]) * parseAmount(multi[2]) * f, kind }
  }
  const all = [...packSize.matchAll(/(\d+(?:[.,]\d+)?)\s*(kg|g|l|dl|cl|ml|st)\b/gi)]
  const m = all[all.length - 1]
  if (!m) return null
  const [f, kind] = TO_BASE[m[2].toLowerCase()]
  return { qty: parseAmount(m[1]) * f, kind }
}

/**
 * How many packs cover the needed amount, or null when the units can't be
 * compared (e.g. "4.8 st" onions vs a "1000 g" bag). Mass and volume are
 * treated as interchangeable (density ≈ 1), which is close enough for dairy,
 * sauces and the like. Spoon-sized needs always round to one pack.
 */
export function estimatePacks(amount: string, unit: string, packSize: string): number | null {
  const need = parseAmount(amount)
  const u = TO_BASE[unit.trim().toLowerCase()]
  const pack = parsePack(packSize)
  if (!u || !pack || !need || need <= 0 || pack.qty <= 0) return null
  const [f, kind] = u
  const sameFamily = kind === pack.kind || (kind !== 'count' && pack.kind !== 'count')
  if (!sameFamily) return null
  return Math.max(1, Math.ceil((need * f) / pack.qty - 0.1))
}

/** An amount in base units (g, ml or st), or null when the unit is unknown. */
export function toBase(amount: string, unit: string): { qty: number; kind: 'mass' | 'vol' | 'count' } | null {
  const n = parseAmount(amount)
  const u = TO_BASE[unit.trim().toLowerCase()]
  if (!u || !n || n <= 0) return null
  return { qty: n * u[0], kind: u[1] }
}

/** How many times bigger the pack is than the need (null when not comparable). */
export function packOverNeed(amount: string, unit: string, packSize: string): number | null {
  const need = toBase(amount, unit)
  const pack = parsePack(packSize)
  if (!need || !pack) return null
  const comparable = need.kind === pack.kind || (need.kind !== 'count' && pack.kind !== 'count')
  return comparable ? pack.qty / need.qty : null
}
