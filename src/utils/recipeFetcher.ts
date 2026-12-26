import { v4 as uuid } from 'uuid'
import type { Ingredient, RecipeSiteRule, RecipeStep, ShoppingCategory } from '../types'
import { categoryFor, classifyIngredient } from '../data/categories'
import { extractRecipeWithAi, extractRecipeFromTextWithAi } from '../api/anthropic'
import { useSettingsStore } from '../store/settingsStore'
import { recordAiUsage } from '../store/aiUsage'
import { proxiedUrl } from '../api/proxy'
import { cleanPartName, partKey, tidyParts } from './recipeParts'

// Any https page can be fetched. Parsing is tried in this order:
//   1. hand-written parsers for a few Swedish sites
//   2. schema.org/Recipe JSON-LD or microdata
//   3. CSS selectors previously learned for this host (via AI, stored in settings)
//   4. common recipe-plugin markup and an "Ingredienser"-heading heuristic
//   5. AI extraction — which also returns selectors that are verified and saved
//      as a learned rule, so the next recipe from that site needs no AI call.
//
// Some sites refuse automatic fetching (ICA's bot protection answers 403 to
// every server, ours included). We don't try to get around that: the user
// copies the recipe from the page instead and pastes it (parseRecipeText).
//
// Sub-headings in a recipe's ingredient list ("Gurksallad", "Sås:") become the
// ingredients' parts (delmoment, see recipeParts.ts) instead of being dropped.


// ── Fraction / amount parsing ─────────────────────────────────────────────────

const UNICODE_FRACTIONS: Record<string, string> = {
  '½': '0.5', '¼': '0.25', '¾': '0.75',
  '⅓': '0.333', '⅔': '0.667', '⅛': '0.125', '⅜': '0.375',
}

export function normalizeAmount(s: string): number {
  let t = s.trim()
  for (const [ch, val] of Object.entries(UNICODE_FRACTIONS)) t = t.replace(ch, val)
  t = t.replace(',', '.')

  // "1 1/2" mixed number
  const mixed = t.match(/^(\d+)\s+(\d+)\/(\d+)$/)
  if (mixed) return parseInt(mixed[1]) + parseInt(mixed[2]) / parseInt(mixed[3])

  // "1/2" fraction
  const frac = t.match(/^(\d+)\/(\d+)$/)
  if (frac) return parseInt(frac[1]) / parseInt(frac[2])

  return parseFloat(t) || 0
}

// ── Unit list ─────────────────────────────────────────────────────────────────

const UNITS = [
  'kilogram', 'kg', 'hektogram', 'hg', 'gram', 'g', 'mg',
  'liter', 'l', 'deciliter', 'dl', 'centiliter', 'cl', 'milliliter', 'ml',
  'matsked', 'msk', 'tesked', 'tsk', 'kryddmått', 'krm',
  'styck', 'stycken', 'st',
  'förpackning', 'förpackningar', 'förp',
  'burk', 'burkar',
  'påse', 'påsar',
  'knippe', 'knippen',
  'klyfta', 'klyftor',
  'skiva', 'skivor',
  'blad',
  'kvist', 'kvistar',
  'näve', 'nävar',
  'cm', 'mm',
]

// Longest first so "deciliter" matches before "liter"
const UNIT_PATTERN = new RegExp(
  `^(${[...UNITS].sort((a, b) => b.length - a.length).join('|')})\\b`,
  'i',
)

// ── Ingredient string parser ──────────────────────────────────────────────────

export function parseIngredientString(raw: string): { amount: number; unit: string; name: string } {
  let s = raw.trim()

  // Replace unicode fractions inline
  for (const [ch, val] of Object.entries(UNICODE_FRACTIONS)) s = s.replace(new RegExp(ch, 'g'), val)

  // Amount pattern: "1 1/2", "1/2", "1.5", "2"
  const amountRe = /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+[.,]\d+|\d+)/
  const amountMatch = s.match(amountRe)

  if (!amountMatch) {
    return { amount: 0, unit: 'st', name: s }
  }

  const amount = normalizeAmount(amountMatch[1])
  let rest = s.slice(amountMatch[1].length).trim()

  const unitMatch = rest.match(UNIT_PATTERN)
  let unit = 'st'
  if (unitMatch) {
    unit = unitMatch[1].toLowerCase()
    rest = rest.slice(unitMatch[0].length).trim()
  }

  // Strip leading punctuation/dash
  const name = rest.replace(/^[-–,]\s*/, '').trim()

  return { amount, unit, name: name || raw }
}

// ── Category detection ────────────────────────────────────────────────────────

function guessCategory(name: string): ShoppingCategory {
  return categoryFor(name)
}

// ── JSON-LD extraction ────────────────────────────────────────────────────────

function extractJsonLdItems(html: string): unknown[] {
  const items: unknown[] = []
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1])
      if (Array.isArray(parsed)) {
        items.push(...parsed)
      } else {
        items.push(parsed)
        if (parsed && typeof parsed === 'object' && '@graph' in parsed) {
          const graph = (parsed as Record<string, unknown>)['@graph']
          if (Array.isArray(graph)) items.push(...graph)
        }
      }
    } catch {
      // malformed JSON-LD — skip
    }
  }
  return items
}

function findRecipeNode(items: unknown[], depth = 0): Record<string, unknown> | null {
  if (depth > 5) return null
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (Array.isArray(item)) {
      const found = findRecipeNode(item, depth + 1)
      if (found) return found
      continue
    }
    const node = item as Record<string, unknown>
    const t = node['@type']
    if (t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'))) {
      return node
    }
    // Recipe nested inside e.g. WebPage.mainEntity or @graph
    const nested = ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']
      .map(k => node[k])
      .filter(v => v && typeof v === 'object')
    if (nested.length) {
      const found = findRecipeNode(nested, depth + 1)
      if (found) return found
    }
  }
  return null
}

function parseServings(raw: unknown): number {
  if (typeof raw === 'number') return raw
  const arr = Array.isArray(raw) ? raw : [raw]
  for (const v of arr) {
    const match = String(v).match(/\d+/)
    if (match) return parseInt(match[0])
  }
  return 4
}

// ── Site-specific parsers ─────────────────────────────────────────────────────

interface ParseResult {
  ingredientStrings: string[]
  portionsBase: number
  title?: string
}

function parseDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

function docTitle(doc: Document): string | undefined {
  return (
    doc.querySelector('h1')?.textContent?.trim() ||
    doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    undefined
  )
}

function portionsFromText(text: string): number {
  const m = text.match(/(\d+)\s*portioner/i)
  return m ? parseInt(m[1]) : 4
}

function brLines(html: string): string[] {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)
}

// landleyskok.se — .ingredient.ingredients, <br> separated, servings in [class*="serving"]
function parseLandleyskok(html: string): ParseResult {
  const doc = parseDoc(html)
  const ingredientStrings = [...doc.querySelectorAll('.ingredient.ingredients')]
    .flatMap(g => brLines(g.innerHTML))
  const servingsText = doc.querySelector('[class*="serving"]')?.textContent ?? ''
  const portionsBase = parseInt(servingsText.match(/\d+/)?.[0] ?? '4')
  return { ingredientStrings, portionsBase, title: docTitle(doc) }
}

// zeinaskitchen.se — .entry-content, ingredients between "N portioner" line and "Gör såhär"
function parseZeinasKitchen(html: string): ParseResult {
  const doc = parseDoc(html)
  const content = doc.querySelector('.entry-content')
  if (!content) throw new Error('Kunde inte hitta receptinnehåll på sidan.')
  // Convert block-level tags to newlines before stripping all tags
  const lines = content.innerHTML
    .replace(/<\/(p|div|li|br|h[1-6])[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)
  const portionsIdx = lines.findIndex(l => /\d+\s*portioner/i.test(l))
  const portionsBase = portionsIdx >= 0 ? portionsFromText(lines[portionsIdx]) : 4
  const startIdx = portionsIdx >= 0 ? portionsIdx + 1 : 0
  const endIdx = lines.findIndex((l, i) => i > startIdx && /^gör så/i.test(l))
  return {
    ingredientStrings: lines.slice(startIdx, endIdx > 0 ? endIdx : undefined),
    portionsBase,
    title: docTitle(doc),
  }
}

// mykitchenstories.se — Elementor: next widget after p.elementor-heading-title "Ingredienser"
function parseMyKitchenStories(html: string): ParseResult {
  const doc = parseDoc(html)
  const heading = [...doc.querySelectorAll('p.elementor-heading-title')]
    .find(e => e.textContent?.trim() === 'Ingredienser')
  const widget = heading?.closest('[data-widget_type]')
  const container = widget?.nextElementSibling?.querySelector('.elementor-widget-container')
  if (!container) throw new Error('Kunde inte hitta ingredienser på sidan.')
  return {
    ingredientStrings: brLines(container.innerHTML),
    portionsBase: 4,
    title: docTitle(doc),
  }
}

// kronfagel.se — tries JSON-LD first, then DOM search near "INGREDIENSER" heading
function parseKronfagel(html: string): ParseResult {
  const doc = parseDoc(html)

  // JSON-LD first (may be present even if not visible in scraped text)
  const ldItems = extractJsonLdItems(html)
  const recipe = findRecipeNode(ldItems)
  if (recipe && Array.isArray(recipe.recipeIngredient) && (recipe.recipeIngredient as unknown[]).length > 0) {
    return {
      ingredientStrings: recipe.recipeIngredient as string[],
      portionsBase: parseServings(recipe.recipeYield),
      title: typeof recipe.name === 'string' ? recipe.name : docTitle(doc),
    }
  }

  // DOM: find heading whose text is exactly "INGREDIENSER" / "Ingredienser"
  const heading = [...doc.querySelectorAll('h1,h2,h3,h4,h5,p,span,div')]
    .find(el => /^ingredienser$/i.test(el.textContent?.trim() ?? ''))

  if (heading) {
    // Look for a <ul>/<ol> as a sibling after the heading
    let sibling: Element | null = heading.nextElementSibling
    while (sibling && !['UL', 'OL'].includes(sibling.tagName)) sibling = sibling.nextElementSibling
    if (sibling) {
      const lines = [...sibling.querySelectorAll('li')].map(li => li.textContent?.trim() ?? '').filter(Boolean)
      if (lines.length > 0) {
        return { ingredientStrings: lines, portionsBase: portionsFromText(doc.body.textContent ?? ''), title: docTitle(doc) }
      }
    }

    // Or inside the heading's parent container
    const parent = heading.parentElement
    if (parent) {
      const list = parent.querySelector('ul, ol')
      if (list) {
        const lines = [...list.querySelectorAll('li')].map(li => li.textContent?.trim() ?? '').filter(Boolean)
        if (lines.length > 0) {
          return { ingredientStrings: lines, portionsBase: portionsFromText(parent.textContent ?? ''), title: docTitle(doc) }
        }
      }
    }
  }

  // Last resort: any list where ≥ 3 items look like ingredients (contain a digit, short text)
  for (const list of doc.querySelectorAll('ul, ol')) {
    const lines = [...list.querySelectorAll('li')].map(li => li.textContent?.trim() ?? '').filter(Boolean)
    if (lines.filter(s => /\d/.test(s) && s.length < 100).length >= 3) {
      return { ingredientStrings: lines, portionsBase: portionsFromText(doc.body.textContent ?? ''), title: docTitle(doc) }
    }
  }

  throw new Error('Kunde inte hitta ingredienser på sidan.')
}

// vivavinomat.se — h2.text--rust "Ingredienser", parent element holds all lines
function parseVivaVinomat(html: string): ParseResult {
  const doc = parseDoc(html)
  const h2 = [...doc.querySelectorAll('h2.text--rust')]
    .find(e => e.textContent?.trim() === 'Ingredienser')
  const parent = h2?.parentElement
  if (!parent) throw new Error('Kunde inte hitta ingredienser på sidan.')
  const ingredientStrings = (parent.textContent ?? '')
    .split('\n')
    .map(s => s.trim())
    .filter(s => s && s !== 'Ingredienser')
  const portionsBase = portionsFromText(parent.textContent ?? '')
  return { ingredientStrings, portionsBase, title: docTitle(doc) }
}

function getSiteParser(hostname: string): ((html: string) => ParseResult) | null {
  if (hostname.includes('landleyskok.se'))    return parseLandleyskok
  if (hostname.includes('zeinaskitchen.se'))  return parseZeinasKitchen
  if (hostname.includes('mykitchenstories.se')) return parseMyKitchenStories
  if (hostname.includes('vivavinomat.se'))    return parseVivaVinomat
  if (hostname.includes('kronfagel.se'))      return parseKronfagel
  return null
}

// ── Shared ingredient builder ─────────────────────────────────────────────────

// Returns true for section headers like "Pesto", "Till servering", "Citronsmörsås"
// that appear in ingredient lists but are not actual ingredients.
// Logic: no digits + ≤ 2 words + no recognised ingredient keyword → header.
// Also catches compound dish names ending in common Swedish component suffixes.
const COMPONENT_SUFFIXES = /sås$|marinad$|deg$|smet$|fyllning$|glasyr$|buljong$|fond$|kräm$|röra$|vinägrett$/i

function isLikelyHeader(s: string): boolean {
  if (/\d/.test(s)) return false                              // has a number → ingredient
  const words = s.trim().split(/\s+/)
  if (/[:：]\s*$/.test(s) && words.length <= 5) return true   // "Till gurksalladen:"
  if (s.length > 2 && s === s.toUpperCase() && /\p{Lu}/u.test(s) && words.length <= 4) return true  // "SÅS"

  if (words.length > 2) return false                          // 3+ words → ingredient description
  const lower = s.toLowerCase()
  // Single-word compound names ending in sauce/component suffixes are headers
  if (words.length === 1 && COMPONENT_SUFFIXES.test(lower)) return true
  const knownIngredient = classifyIngredient(lower) !== null
  return !knownIngredient
}

/** Ingredient rows from lines; a heading line names the part the rows after it belong to. */
function buildIngredients(strings: string[], portionsBase: number, dishName?: string): Ingredient[] {
  let part: string | undefined
  const out: Ingredient[] = []
  for (const raw of strings) {
    const s = raw?.trim()
    if (!s) continue
    if (isLikelyHeader(s)) { part = cleanPartName(s); continue }
    const { amount, unit, name } = parseIngredientString(s)
    out.push({ id: uuid(), name, amount, unit, category: guessCategory(name), portionsBase, ...(part ? { part } : {}) })
  }
  return tidyParts(out, dishName)
}

/**
 * Steps from lines; a short line without a full stop that ends in ":" or
 * names one of the recipe's parts is that part's heading.
 */
function stepsWithParts(lines: string[], parts: string[]): RecipeStep[] | undefined {
  const known = new Set(parts.map(partKey))
  let part: string | undefined
  const steps: RecipeStep[] = []
  for (const raw of lines) {
    const t = raw.trim()
    if (!t) continue
    const short = t.length <= 40 && !/[.!?]$/.test(t)
    if (short && (/[:：]$/.test(t) || known.has(partKey(cleanPartName(t))))) {
      part = parts.find(p => partKey(p) === partKey(cleanPartName(t))) ?? cleanPartName(t)
      continue
    }
    steps.push({ id: uuid(), text: t, ...(part ? { part } : {}) })
  }
  return steps.length ? steps : undefined
}

// ── Instructions extraction ───────────────────────────────────────────────────

function extractInstructions(raw: unknown): RecipeStep[] {
  if (!raw) return []

  const sectioned: Array<{ text: string; part?: string }> = []
  const texts = { push: (...t: string[]) => sectioned.push(...t.map(text => ({ text }))) }

  if (typeof raw === 'string') {
    texts.push(...raw.split(/\n+/).map(s => s.trim()).filter(Boolean))
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const t = item.trim(); if (t) texts.push(t)
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        if (obj['@type'] === 'HowToSection' && Array.isArray(obj.itemListElement)) {
          const part = typeof obj.name === 'string' && obj.name.trim() ? cleanPartName(obj.name) : undefined
          for (const sub of obj.itemListElement) {
            const t = ((sub as Record<string, unknown>).text ?? (sub as Record<string, unknown>).name ?? '') as string
            if (t.trim()) sectioned.push({ text: t.trim(), part })
          }
        } else {
          const t = ((obj.text ?? obj.name) ?? '') as string
          if (t.trim()) texts.push(t.trim())
        }
      }
    }
  }

  return tidyParts(sectioned.map(({ text, part }) => ({ id: uuid(), text, ...(part ? { part } : {}) })))
}

// ── Generic DOM helpers ───────────────────────────────────────────────────────

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'DT', 'DD'])

/** Text of an element split into visual lines (on <br> and block elements). */
function elementLines(el: Element): string[] {
  let out = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { out += node.textContent ?? ''; return }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const e = node as Element
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'BUTTON', 'svg'].includes(e.tagName)) return
    if (e.tagName === 'BR') { out += '\n'; return }
    const block = BLOCK_TAGS.has(e.tagName)
    if (block) out += '\n'
    e.childNodes.forEach(walk)
    if (block) out += '\n'
  }
  walk(el)
  return out
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function safeQueryAll(root: ParentNode, selector: string | undefined): Element[] {
  if (!selector) return []
  try {
    return [...root.querySelectorAll(selector)]
  } catch {
    return []  // invalid selector
  }
}

/** Lines from all elements matching selector; nested matches are de-duplicated. */
function linesBySelector(doc: Document, selector: string | undefined): string[] {
  const els = safeQueryAll(doc, selector)
  const outer = els.filter(e => !els.some(o => o !== e && o.contains(e)))
  return outer.flatMap(elementLines)
}

function textBySelector(doc: Document, selector: string | undefined): string | undefined {
  const el = safeQueryAll(doc, selector)[0]
  const t = el?.textContent?.replace(/\s+/g, ' ').trim()
  return t || undefined
}

function servingsFromText(text: string | undefined): number | undefined {
  if (!text) return undefined
  const m = text.match(/(\d+)\s*(portioner|portion|pers|personer|servings|serves|st)?/i)
  const n = m ? parseInt(m[1]) : NaN
  return n > 0 && n < 100 ? n : undefined
}

function toSteps(texts: string[]): RecipeStep[] | undefined {
  const steps = texts.map(t => t.trim()).filter(Boolean).map(text => ({ id: uuid(), text }))
  return steps.length ? steps : undefined
}

function hostKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '')
}

// ── Generic parsers (no AI) ───────────────────────────────────────────────────

interface Extracted {
  ingredientStrings: string[]
  portionsBase: number
  title?: string
  instructions?: RecipeStep[]
}

function fromJsonLd(html: string): Extracted | null {
  const recipe = findRecipeNode(extractJsonLdItems(html))
  if (!recipe) return null
  const raw = recipe.recipeIngredient ?? recipe.ingredients
  const ingredientStrings = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : [])
    .filter((x): x is string => typeof x === 'string')
    .map(decodeEntities)
  if (ingredientStrings.length === 0) return null
  const instr = extractInstructions(recipe.recipeInstructions).map(s => ({ ...s, text: decodeEntities(s.text) }))
  return {
    ingredientStrings,
    portionsBase: parseServings(recipe.recipeYield),
    title: typeof recipe.name === 'string' ? decodeEntities(recipe.name) : undefined,
    instructions: instr.length ? instr : undefined,
  }
}

function decodeEntities(s: string): string {
  if (!/[&<]/.test(s)) return s.trim()
  const d = new DOMParser().parseFromString(`<body>${s}</body>`, 'text/html')
  return (d.body.textContent ?? s).replace(/\s+/g, ' ').trim()
}

function fromRule(doc: Document, rule: RecipeSiteRule): Extracted | null {
  const ingredientStrings = linesBySelector(doc, rule.ingredientSelector)
  if (ingredientStrings.length < 2) return null
  return {
    ingredientStrings,
    portionsBase: servingsFromText(textBySelector(doc, rule.servingsSelector))
      ?? portionsFromText(doc.body.textContent ?? ''),
    title: textBySelector(doc, rule.titleSelector) ?? docTitle(doc),
    instructions: toSteps(linesBySelector(doc, rule.instructionSelector)),
  }
}

// Markup used by popular recipe plugins / schema.org microdata.
const KNOWN_MARKUP: RecipeSiteRule[] = [
  { ingredientSelector: '[itemprop="recipeIngredient"], [itemprop="ingredients"]', instructionSelector: '[itemprop="recipeInstructions"]', servingsSelector: '[itemprop="recipeYield"]', learnedAt: '' },
  { ingredientSelector: '.wprm-recipe-ingredient', instructionSelector: '.wprm-recipe-instruction-text', titleSelector: '.wprm-recipe-name', servingsSelector: '.wprm-recipe-servings', learnedAt: '' },
  { ingredientSelector: '.tasty-recipes-ingredients li', instructionSelector: '.tasty-recipes-instructions li', titleSelector: '.tasty-recipes-title', servingsSelector: '.tasty-recipes-yield', learnedAt: '' },
  { ingredientSelector: '.mv-create-ingredients li', instructionSelector: '.mv-create-instructions li', titleSelector: '.mv-create-title', learnedAt: '' },
  { ingredientSelector: '.ingredients li, .recipe-ingredients li, .ingredient-list li', instructionSelector: '.instructions li, .recipe-instructions li, .recipe-steps li', learnedAt: '' },
]

const INGREDIENT_HEADING = /^(ingredienser|ingredients?|ingredienten|zutaten|ingrédients|ingredientes|ingredienti|du behöver|det här behöver du)\s*:?$/i
const INSTRUCTION_HEADING = /^(gör så här|så gör du|instruktioner|tillagning|tillvägagångssätt|gör såhär|instructions|method|directions|preparation|steps|zubereitung|préparation)\s*:?$/i

/** Finds the first list (or line-broken block) following a heading matching `re`. */
function linesAfterHeading(doc: Document, re: RegExp): string[] {
  const headings = [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6,strong,b,p,span,div,dt,th')]
    .filter(el => re.test(el.textContent?.replace(/\s+/g, ' ').trim() ?? ''))
  for (const heading of headings) {
    // Walk forward through following elements (siblings, then ancestors' siblings)
    let node: Element | null = heading
    for (let hops = 0; node && hops < 6; hops++) {
      let sib: Element | null = node.nextElementSibling
      for (let i = 0; sib && i < 4; i++, sib = sib.nextElementSibling) {
        const list = sib.matches('ul,ol') ? sib : sib.querySelector('ul,ol')
        if (list) {
          const lines = [...list.querySelectorAll(':scope > li')].map(li => elementLines(li).join(' ')).filter(Boolean)
          if (lines.length >= 2) return lines
        }
        const lines = elementLines(sib)
        if (lines.length >= 2 && lines.every(l => l.length < 200)) return lines
      }
      node = node.parentElement
    }
  }
  return []
}

function fromHeuristics(doc: Document): Extracted | null {
  for (const rule of KNOWN_MARKUP) {
    const r = fromRule(doc, rule)
    if (r) return r
  }
  const ingredientStrings = linesAfterHeading(doc, INGREDIENT_HEADING)
  if (ingredientStrings.length < 2) return null
  return {
    ingredientStrings,
    portionsBase: portionsFromText(doc.body.textContent ?? ''),
    title: docTitle(doc),
    instructions: toSteps(linesAfterHeading(doc, INSTRUCTION_HEADING)),
  }
}

// ── Learning from AI ──────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** True if the selector reproduces (most of) what the AI read off the page. */
function selectorMatches(doc: Document, selector: string | undefined, expected: string[]): boolean {
  if (!selector || expected.length === 0) return false
  const got = linesBySelector(doc, selector).map(norm).filter(Boolean)
  if (got.length === 0 || got.length > expected.length * 1.5 + 3) return false
  const gotJoined = got.join('|')
  const hits = expected.filter(e => {
    const n = norm(e)
    return n && (got.includes(n) || gotJoined.includes(n))
  }).length
  return hits / expected.length >= 0.7
}

function learnRule(host: string, doc: Document, ai: Awaited<ReturnType<typeof extractRecipeWithAi>>): boolean {
  if (!selectorMatches(doc, ai.ingredientSelector, ai.ingredients)) return false
  const rule: RecipeSiteRule = {
    ingredientSelector: ai.ingredientSelector!,
    learnedAt: new Date().toISOString().slice(0, 10),
  }
  if (selectorMatches(doc, ai.instructionSelector, ai.instructions)) rule.instructionSelector = ai.instructionSelector
  if (ai.title && textBySelector(doc, ai.titleSelector) && norm(textBySelector(doc, ai.titleSelector)!) === norm(ai.title)) {
    rule.titleSelector = ai.titleSelector
  }
  if (ai.servings && servingsFromText(textBySelector(doc, ai.servingsSelector)) === ai.servings) {
    rule.servingsSelector = ai.servingsSelector
  }
  useSettingsStore.getState().setRecipeSiteRule(host, rule)
  return true
}

// ── Public API ────────────────────────────────────────────────────────────────

export type RecipeSource = 'site-parser' | 'json-ld' | 'learned' | 'heuristic' | 'ai'

export interface RecipeFetchResult {
  ingredients: Ingredient[]
  portionsBase: number
  title?: string
  instructions?: RecipeStep[]
  source: RecipeSource
  /** Set when AI was used: whether a reusable rule for the site was saved. */
  learned?: boolean
}

function finish(e: Extracted, source: RecipeSource): RecipeFetchResult | null {
  const ingredients = buildIngredients(e.ingredientStrings, e.portionsBase, e.title)
  if (ingredients.length === 0) return null
  return { ingredients, portionsBase: e.portionsBase, title: e.title, instructions: e.instructions, source }
}

/** Sites known to refuse automatic fetching (bot protection): no point asking. */
const BLOCKED_SITES: Array<[RegExp, string]> = [[/(^|\.)ica\.se$/i, 'ICA']]

/** The site won't let the app fetch the page: the recipe has to be copied and pasted instead. */
export class RecipeBlockedError extends Error {
  constructor(site: string) {
    super(`${site} stoppar automatisk hämtning av sina recept. Öppna receptet, markera allt (⌘A eller Ctrl+A), kopiera och klistra in det här nedanför.`)
    this.name = 'RecipeBlockedError'
  }
}

export async function fetchRecipeFromUrl(url: string): Promise<RecipeFetchResult> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new Error('Ogiltig URL.')
  }
  if (parsedUrl.protocol === 'http:') parsedUrl.protocol = 'https:'
  if (parsedUrl.protocol !== 'https:') throw new Error('Ogiltig URL.')
  url = parsedUrl.toString()
  const hostname = parsedUrl.hostname
  const host = hostKey(hostname)

  const blocked = BLOCKED_SITES.find(([re]) => re.test(hostname))
  if (blocked) throw new RecipeBlockedError(blocked[1])
  const res = await fetch(proxiedUrl(url))
  // 403/429: the site's bot protection turned the request away.
  if (res.status === 403 || res.status === 429) throw new RecipeBlockedError(host)
  if (!res.ok) throw new Error(`Kunde inte hämta sidan (HTTP ${res.status}).`)
  const html = await res.text()
  const doc = parseDoc(html)

  const settings = useSettingsStore.getState().settings
  const learnedRule = settings.recipeSiteRules?.[host]

  // Instructions are sometimes missing from an otherwise good parse — fill in
  // from the learned rule or heuristics in that case.
  const withInstructions = (r: RecipeFetchResult): RecipeFetchResult => {
    if (r.instructions?.length) return r
    const instr = (learnedRule && toSteps(linesBySelector(doc, learnedRule.instructionSelector)))
      ?? toSteps(linesAfterHeading(doc, INSTRUCTION_HEADING))
    return instr ? { ...r, instructions: instr } : r
  }

  // 1. Hand-written site parsers
  const siteParser = getSiteParser(hostname)
  if (siteParser) {
    try {
      const r = finish(siteParser(html), 'site-parser')
      if (r) {
        const instr = learnedRule && toSteps(linesBySelector(doc, learnedRule.instructionSelector))
        return instr ? { ...r, instructions: instr } : r
      }
    } catch { /* fall through to generic parsing */ }
  }

  // 2. schema.org/Recipe JSON-LD
  const ld = fromJsonLd(html)
  const ldResult = ld && finish(ld, 'json-ld')
  if (ldResult) return withInstructions(ldResult)

  // 3. Learned rule for this site
  if (learnedRule) {
    const r = fromRule(doc, learnedRule)
    const result = r && finish(r, 'learned')
    if (result) {
      // Read with selectors the AI found earlier: an AI call saved.
      recordAiUsage({ feature: 'recipe', saved: true, items: 1 })
      return withInstructions(result)
    }
    // Rule no longer works (site redesign?) — fall through and let AI re-learn.
  }

  // 4. Generic heuristics
  const h = fromHeuristics(doc)
  const hResult = h && finish(h, 'heuristic')
  if (hResult) return hResult

  // 5. AI — and learn selectors for next time
  const ai = await extractRecipeWithAi(url, html, settings)
  const portionsBase = ai.servings ?? 4
  const ingredients = buildIngredients(ai.ingredients, portionsBase, ai.title)
  if (ingredients.length === 0) throw new Error('Hittade inga ingredienser på sidan.')
  let learned = false
  try {
    learned = learnRule(host, doc, ai)
    if (!learned && learnedRule) useSettingsStore.getState().setRecipeSiteRule(host, null)
  } catch { /* learning is best-effort */ }
  return {
    ingredients,
    portionsBase,
    title: ai.title,
    instructions: toSteps(ai.instructions),
    source: 'ai',
    learned,
  }
}

// ── Pasted recipes ────────────────────────────────────────────────────────────

/** Step numbers and portion pickers: page furniture, in the ingredients and the steps alike. */
const FURNITURE = /^([-+−–]|\d+|steg \d+|portioner|antal portioner|\d+\s*(portioner|port\.?|personer|pers\.?))$/i
/** Buttons and links next to an ingredient list ("Lägg i inköpslistan", "Skriv ut"). */
const isButton = (l: string) => l.split(' ').length <= 4 && /(inköpslist|handla|skriv ut|spara|visa (fler|alla)|betyg)/i.test(l)
/** Headings where the steps end on a recipe page. */
const AFTER_STEPS = /^(tips|näringsvärden?( per portion)?|näring|betyg|betygsätt|kommentarer|recensioner|relaterade recept|fler recept|liknande recept|du kanske också gillar|annons)\s*[:!]?$/i
/** A line that is only an amount and unit ("500 g", "1/2 dl"), its ingredient on the next line. */
const AMOUNT_ONLY = new RegExp(`^(\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+[.,]?\\d*|[½¼¾⅓⅔])\\s*(${UNITS.join('|')})?\\.?$`, 'i')

/** Recipe text with "Ingredienser" (and "Gör så här") headings, as copied from most recipe pages. */
function fromPlainText(text: string): Extracted | null {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const start = lines.findIndex(l => INGREDIENT_HEADING.test(l))
  const instrAt = lines.findIndex((l, i) => i > start && INSTRUCTION_HEADING.test(l))
  let ing = start >= 0
    ? lines.slice(start + 1, instrAt > start ? instrAt : undefined)
    // No heading (just the list pasted): the lines up to the steps.
    : lines.slice(0, instrAt >= 0 ? instrAt : undefined)
  ing = ing.filter(l => !FURNITURE.test(l) && !isButton(l))
  // "500 g" + "kycklingfilé" on two lines → one row.
  const joined: string[] = []
  for (let i = 0; i < ing.length; i++) {
    if (AMOUNT_ONLY.test(ing[i]) && i + 1 < ing.length && !AMOUNT_ONLY.test(ing[i + 1])) { joined.push(`${ing[i]} ${ing[i + 1]}`); i++ }
    else joined.push(ing[i])
  }
  // Ingredient rows are short; most have an amount or are known ingredients.
  const rows = joined.filter(l => l.length <= 120)
  const looksRight = rows.filter(l => /\d|[½¼¾]/.test(l) || classifyIngredient(l.toLowerCase()) !== null).length
  if (rows.length < 2 || looksRight < rows.length * 0.5) return null
  let steps: string[] = []
  if (instrAt >= 0) {
    for (const l of lines.slice(instrAt + 1)) {
      if (AFTER_STEPS.test(l)) break
      if (!FURNITURE.test(l)) steps.push(l.replace(/^\d+[.)]\s+/, ''))
    }
  }
  steps = steps.filter(l => l.length > 1)
  return { ingredientStrings: rows, portionsBase: portionsFromText(text), instructions: steps.length ? steps.map(text => ({ id: uuid(), text })) : undefined }
}

/**
 * A recipe the user copied from a page and pasted (sites that refuse
 * automatic fetching, or a recipe from a book or a message). The copied
 * markup is used when the clipboard has it (lists and headings survive), then
 * the plain text, then AI.
 */
export async function parseRecipeText(text: string, html?: string, url?: string): Promise<RecipeFetchResult> {
  if (!text.trim() && !html?.trim()) throw new Error('Klistra in receptet först.')
  const host = url ? (() => { try { return hostKey(new URL(url).hostname) } catch { return '' } })() : ''
  const learnedRule = host ? useSettingsStore.getState().settings.recipeSiteRules?.[host] : undefined
  const withParts = (r: RecipeFetchResult): RecipeFetchResult => {
    const parts = [...new Set(r.ingredients.map(i => i.part).filter((p): p is string => !!p))]
    const steps = r.instructions && stepsWithParts(r.instructions.map(s => s.text), parts)
    return steps ? { ...r, instructions: r.instructions!.some(s => s.part) ? r.instructions : steps } : r
  }

  if (html?.trim()) {
    const doc = parseDoc(html)
    const ld = fromJsonLd(html)
    const fromLd = ld && finish(ld, 'json-ld')
    if (fromLd) return withParts(fromLd)
    const rule = learnedRule && fromRule(doc, learnedRule)
    const fromLearned = rule && finish(rule, 'learned')
    if (fromLearned) return withParts(fromLearned)
    const h = fromHeuristics(doc)
    const fromMarkup = h && finish(h, 'heuristic')
    if (fromMarkup && fromMarkup.ingredients.length >= 2) return withParts(fromMarkup)
  }

  const plain = fromPlainText(text || (html ? parseDoc(html).body.innerText ?? '' : ''))
  const fromText = plain && finish(plain, 'heuristic')
  if (fromText) return withParts(fromText)

  const ai = await extractRecipeFromTextWithAi(text, useSettingsStore.getState().settings)
  const portionsBase = ai.servings ?? 4
  const ingredients = buildIngredients(ai.ingredients, portionsBase, ai.title)
  if (ingredients.length === 0) throw new Error('Hittade inga ingredienser i texten.')
  const parts = [...new Set(ingredients.map(i => i.part).filter((p): p is string => !!p))]
  return { ingredients, portionsBase, title: ai.title, instructions: stepsWithParts(ai.instructions, parts), source: 'ai' }
}
