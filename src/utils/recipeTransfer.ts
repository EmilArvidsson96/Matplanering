/**
 * Recipes in and out of the app as JSON, made to be worked on outside it (with
 * Claude, say) and read back in.
 *
 * The file is the library's own format, tidied: ids of single ingredients and
 * steps, AI results and found pictures stay in the app, portions are given once
 * per recipe, and each recipe says what it's missing. A guide with the rules and
 * the allowed values comes first, so the file explains itself.
 *
 * Reading is forgiving: also the app's plain library.json, a single recipe, a
 * list, or a chat answer with the JSON somewhere in it. A recipe that has the
 * same id or name as one in the library is a conflict the user answers
 * (ImportChoice); nothing is replaced without that.
 */
import { v4 as uuid } from 'uuid'
import type { Carb, Cuisine, Dish, DishType, Ingredient, Protein, RecipeStep, ShoppingCategory, Tag } from '../types'
import { CATEGORY_ORDER, categoryFor, isShoppingCategory, migrateCategory } from '../data/categories'
import { computeCompleteness } from './recipeCompleteness'
import { normalizeAmount, parseIngredientString } from './recipeFetcher'

const FORMAT = 'matplanering-recept'
const VERSION = 1

// ── Allowed values ──────────────────────────────────────────────────────────

const PROTEINS: Protein[] = ['kyckling', 'nöt', 'fläsk', 'fisk', 'skaldjur', 'lamm', 'vilt', 'vegetarisk', 'vegan']
const CARBS: Carb[] = ['ris', 'pasta', 'potatis', 'nudlar', 'bröd', 'ingen']
const CUISINES: Cuisine[] = ['svensk', 'italiensk', 'asiatisk', 'japansk', 'koreansk', 'indisk', 'mellanöstern', 'mexikansk', 'fransk', 'nordafrikansk', 'övrigt']
const TYPES: DishType[] = ['soppa', 'sallad', 'paj', 'gryta', 'grillat', 'bowl', 'burgare', 'taco', 'wrap', 'pizza', 'pasta', 'curry', 'risotto', 'omelett', 'smörgås', 'wok', 'sushi', 'köttbit']
const TAGS: Tag[] = ['snabb', 'festlig', 'barnvänlig', 'lowfodmap', 'lchf', 'stark', 'lågfett']

const GUIDE = {
  om: 'Recept från hushållets matplaneringsapp. Ändra eller lägg till recept i "dishes" och ge tillbaka hela JSON-filen. Den läses in i appen under Bibliotek → Importera, som en fil eller inklistrad text.',
  regler: [
    'Behåll "id" på recept som redan finns, så att appen vet vilket recept som ska uppdateras. Utelämna "id" på nya recept.',
    'Recept du inte har ändrat kan utelämnas. Fält du inte vill röra kan också utelämnas; ett tomt fält (t.ex. [] eller "") betyder att innehållet ska tas bort när receptet skrivs över.',
    '"missing" listar vad receptet saknar. Fältet är bara till hjälp och läses inte in.',
    'Skriv gärna en mening i "comment" om vad du har ändrat och varför. Den visas vid importen men sparas inte.',
    '"portions" är antalet portioner som alla mängder gäller för. Ger receptet något annat än portioner, skriv vad i "yieldUnit", t.ex. "bullar".',
    'ingredients: "name" är varan som den heter i butiken, utan mängd. "amount" är ett tal, 0 för "efter smak". "unit" är helst st, g, kg, ml, dl, l, msk, tsk eller krm. "category" kan utelämnas, då väljer appen.',
    'instructions: ett moment per steg, på svenska. Skriv inte ut mängder i stegen, appen visar dem bredvid ingrediensens namn.',
    '"part" är delmomentet som ingrediensen eller steget hör till, t.ex. "Gurksallad". Använd samma namn i ingredients och instructions. Utelämna för rättens huvuddel.',
    'preferredMonths är månader (1–12) när rätten passar bäst. Tom lista betyder året om.',
    'Hitta inte på länkar i "recipeUrl". Lämna tomt om källan är okänd.',
    'protein, carb, cuisine, type, tags och category får bara ha värdena i "allowedValues".',
  ],
  allowedValues: { protein: PROTEINS, carb: CARBS, cuisine: CUISINES, type: TYPES, tags: TAGS, category: CATEGORY_ORDER },
  exempel: {
    name: 'Hoisinkyckling med gurksallad',
    portions: 4,
    protein: ['kyckling'], carb: ['ris'], cuisine: 'asiatisk', type: [], tags: ['snabb'],
    ingredients: [
      { name: 'Kycklinglårfilé', amount: 600, unit: 'g' },
      { name: 'Gurka', amount: 1, unit: 'st', part: 'Gurksallad' },
    ],
    instructions: [
      { text: 'Stek kycklinglårfilén gyllene och genomstekt.' },
      { text: 'Skiva gurkan tunt.', part: 'Gurksallad' },
    ],
    comment: 'Nytt recept.',
  },
}

// ── Export ──────────────────────────────────────────────────────────────────

interface PortableIngredient {
  name: string
  amount: number
  unit: string
  category: ShoppingCategory
  part?: string
  /** Only when it differs from the recipe's (old, mixed recipes). */
  portions?: number
}

interface PortableDish {
  id: string
  name: string
  portions: number
  yieldUnit?: string
  protein: Protein[]
  carb: Carb[]
  cuisine: Cuisine
  type: DishType[]
  tags: Tag[]
  preferredMonths: number[]
  recipeUrl: string
  imageUrl?: string
  ingredients: PortableIngredient[]
  instructions: { text: string; part?: string }[]
  notes: string
}

/** Trimmed the way a file is read, so an untouched export reads back as unchanged. */
function toPortable(d: Dish): PortableDish {
  const ingredients = (d.ingredients ?? []).filter(i => i.name?.trim())
  const portions = ingredients[0]?.portionsBase || 4
  const part = (x: { part?: string }) => (x.part?.trim() ? { part: x.part.trim() } : {})
  return {
    id: d.id,
    name: d.name.trim(),
    portions,
    ...(d.yieldUnit?.trim() ? { yieldUnit: d.yieldUnit.trim() } : {}),
    protein: d.protein ?? [],
    carb: d.carb ?? [],
    cuisine: d.cuisine || 'övrigt',
    type: d.type ?? [],
    tags: d.tags ?? [],
    preferredMonths: [...(d.preferredMonths ?? [])].sort((a, b) => a - b),
    recipeUrl: d.recipeUrl?.trim() ?? '',
    ...(d.imageUrl?.trim() ? { imageUrl: d.imageUrl.trim() } : {}),
    ingredients: ingredients.map(i => ({
      name: i.name.trim(), amount: i.amount > 0 ? i.amount : 0, unit: i.unit?.trim() ?? '', category: i.category,
      ...part(i),
      ...((i.portionsBase || 4) !== portions ? { portions: i.portionsBase || 4 } : {}),
    })),
    instructions: (d.instructions ?? []).filter(s => s.text?.trim()).map(s => ({ text: s.text.trim(), ...part(s) })),
    notes: d.notes?.trim() ?? '',
  }
}

/** Has no ingredients or no steps: can't be cooked or shopped from. */
export const isUnfinished = (d: Dish) => !d.ingredients?.length || !d.instructions?.length

/** The export file for these recipes. */
export function exportRecipes(dishes: Dish[]): string {
  return layout({
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    guide: GUIDE,
    dishes: dishes.map(d => ({
      ...toPortable(d),
      missing: computeCompleteness(d).fields.filter(f => !f.done && f.id !== 'recipeUrl').map(f => f.id),
    })),
  })
}

/** Indented JSON with short objects on one line: an ingredient a row, and half the length to paste into a chat. */
function layout(v: unknown, indent = ''): string {
  const inline = JSON.stringify(v)
  if (typeof v !== 'object' || v === null || inline.length <= 120) return inline
  const inner = indent + '  '
  const rows = Array.isArray(v)
    ? v.map(x => inner + layout(x, inner))
    : Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${layout(x, inner)}`)
  const [open, close] = Array.isArray(v) ? '[]' : '{}'
  return `${open}\n${rows.join(',\n')}\n${indent}${close}`
}

export function exportFileName(dishes: Dish[]): string {
  if (dishes.length !== 1) return `recept-${new Date().toLocaleDateString('sv-SE')}.json`
  const slug = dishes[0].name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return `recept-${slug || 'namnlost'}.json`
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** What a file may set on a recipe. Pictures found by the app, AI results and history are never touched. */
type Content = Pick<Dish,
  'name' | 'protein' | 'carb' | 'cuisine' | 'type' | 'tags' | 'preferredMonths' | 'recipeUrl' | 'imageUrl'
  | 'yieldUnit' | 'ingredients' | 'instructions' | 'notes'>

const CONTENT_KEYS = [
  'name', 'protein', 'carb', 'cuisine', 'type', 'tags', 'preferredMonths', 'recipeUrl', 'imageUrl',
  'yieldUnit', 'ingredients', 'instructions', 'notes',
] as const satisfies readonly (keyof Content)[]

export interface ReadRecipe {
  id?: string
  name: string
  /** Only the fields the file has: the others are left as they are. */
  content: Partial<Content>
  /** What was changed and why, written by whoever edited the file. */
  comment?: string
  /** Values that couldn't be used. */
  warnings: string[]
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const has = (o: Json, key: string) => o[key] !== undefined && o[key] !== null
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v])

/** Every JSON value in a text: the whole of it, its ```json blocks, or the part between the outer brackets. */
function findJson(source: string): unknown[] {
  const tryParse = (s: string): unknown[] => { try { return [JSON.parse(s)] } catch { return [] } }
  const s = source.replace(/^\uFEFF/, '').trim()
  const whole = tryParse(s)
  if (whole.length) return whole
  const blocks = [...s.matchAll(/```[a-z]*\s*\n([\s\S]*?)```/gi)].flatMap(m => tryParse(m[1]))
  if (blocks.length) return blocks
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const from = s.indexOf(open)
    const to = s.lastIndexOf(close)
    if (from >= 0 && to > from) {
      const found = tryParse(s.slice(from, to + 1))
      if (found.length) return found
    }
  }
  return []
}

function recipeObjects(v: unknown): Json[] {
  if (Array.isArray(v)) return v.flatMap(recipeObjects)
  if (!isObject(v)) return []
  for (const key of ['dishes', 'recipes', 'recept']) if (Array.isArray(v[key])) return recipeObjects(v[key])
  return ['name', 'ingredients', 'instructions'].some(k => has(v, k)) ? [v] : []
}

/** Recipes in a text. Throws (in Swedish) when there is nothing to import. */
export function readRecipes(source: string, overrides?: Record<string, ShoppingCategory>): ReadRecipe[] {
  const values = findJson(source)
  if (values.length === 0) {
    throw new Error('Det går inte att läsa innehållet. Kontrollera att hela JSON-texten är med, från första { till sista }.')
  }
  if (values.some(v => isObject(v) && v.format === FORMAT && Number(v.version) > VERSION)) {
    throw new Error('Filen är gjord med en nyare version av appen. Ladda om sidan och försök igen.')
  }
  const recipes = values.flatMap(recipeObjects).map(o => readRecipe(o, overrides))
  if (recipes.length === 0) throw new Error('Hittade inga recept i innehållet.')
  return recipes
}

function readRecipe(o: Json, overrides?: Record<string, ShoppingCategory>): ReadRecipe {
  const warnings: string[] = []
  const content: Partial<Content> = {}

  function allowed<T extends string>(key: string, label: string, values: readonly T[]): T[] {
    const out = new Set<T>()
    for (const raw of list(o[key])) {
      const v = text(raw).toLowerCase() as T
      if (values.includes(v)) out.add(v)
      else if (v) warnings.push(`${label} "${text(raw)}" finns inte i appen och togs inte med.`)
    }
    return [...out]
  }
  function link(key: 'recipeUrl' | 'imageUrl', label: string) {
    const v = text(o[key])
    if (!v || /^https?:\/\//i.test(v)) return v
    warnings.push(`${label} är inte en webbadress och togs inte med.`)
    return undefined
  }

  const name = text(o.name)
  if (name) content.name = name
  if (has(o, 'protein')) content.protein = allowed('protein', 'Protein', PROTEINS)
  if (has(o, 'carb')) content.carb = allowed('carb', 'Kolhydrat', CARBS)
  if (has(o, 'cuisine')) content.cuisine = allowed('cuisine', 'Kök', CUISINES)[0] ?? 'övrigt'
  if (has(o, 'type')) content.type = allowed('type', 'Typ', TYPES)
  if (has(o, 'tags')) content.tags = allowed('tags', 'Tagg', TAGS)
  if (has(o, 'preferredMonths')) {
    content.preferredMonths = [...new Set(list(o.preferredMonths).map(Number))]
      .filter(m => Number.isInteger(m) && m >= 1 && m <= 12).sort((a, b) => a - b)
  }
  if (has(o, 'recipeUrl')) { const v = link('recipeUrl', 'Receptlänken'); if (v !== undefined) content.recipeUrl = v }
  if (has(o, 'imageUrl')) { const v = link('imageUrl', 'Bildlänken'); if (v !== undefined) content.imageUrl = v || undefined }
  if (has(o, 'yieldUnit')) content.yieldUnit = text(o.yieldUnit)
  if (has(o, 'notes')) content.notes = text(o.notes)

  if (has(o, 'ingredients')) {
    const own = Number(o.portions)
    const portions = own > 0 ? own : undefined
    let guessed = false
    content.ingredients = list(o.ingredients).flatMap((raw): Ingredient[] => {
      const i: Json = isObject(raw) ? raw : { ...parseIngredientString(text(raw)) }
      const ingName = text(i.name)
      if (!ingName) return []
      const base = [i.portions, i.portionsBase, portions].map(Number).find(n => n > 0)
      if (!base) guessed = true
      const amount = typeof i.amount === 'number' ? i.amount : normalizeAmount(text(i.amount))
      const category = text(i.category).toLowerCase()
      const part = text(i.part)
      return [{
        id: uuid(),
        name: ingName,
        amount: Number.isFinite(amount) && amount > 0 ? amount : 0,
        unit: has(i, 'unit') ? text(i.unit) : 'st',
        category: isShoppingCategory(category) ? migrateCategory(category, ingName) : categoryFor(ingName, category, overrides),
        portionsBase: base ?? 4,
        ...(part ? { part } : {}),
      }]
    })
    if (guessed) warnings.push('Antal portioner saknas. Appen räknar med 4.')
  }
  if (has(o, 'instructions')) {
    content.instructions = list(o.instructions).flatMap((raw): RecipeStep[] => {
      const s: Json = isObject(raw) ? raw : { text: raw }
      const part = text(s.part)
      return text(s.text) ? [{ id: uuid(), text: text(s.text), ...(part ? { part } : {}) }] : []
    })
  }

  return { id: text(o.id) || undefined, name, content, comment: text(o.comment) || undefined, warnings }
}

// ── Comparing with the library ──────────────────────────────────────────────

/** What to do with a recipe that is already in the library. */
export type ImportChoice = 'replace' | 'merge' | 'variant' | 'skip'

export interface ImportItem {
  key: string
  recipe: ReadRecipe
  /**
   * new = not in the library; conflict = same id or name as `existing`;
   * same = identical to it; duplicate = the file has the recipe twice, so it
   * can only become a variant; invalid = no name.
   */
  status: 'new' | 'conflict' | 'same' | 'duplicate' | 'invalid'
  existing?: Dish
  matchedBy?: 'id' | 'name'
}

export const nameKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

export function planImport(recipes: ReadRecipe[], dishes: Dish[]): ImportItem[] {
  const byId = new Map(dishes.map(d => [d.id, d]))
  const byName = new Map([...dishes].reverse().map(d => [nameKey(d.name), d]))
  const taken = new Set<string>()
  return recipes.map((recipe, i): ImportItem => {
    const key = String(i)
    const sameId = recipe.id ? byId.get(recipe.id) : undefined
    const existing = sameId ?? (recipe.name ? byName.get(nameKey(recipe.name)) : undefined)
    if (!existing && !recipe.name) return { key, recipe, status: 'invalid' }
    const matchedBy = existing && (sameId ? 'id' as const : 'name' as const)

    // Two recipes in the file must not end up in the same place.
    const claims = existing ? [`id:${existing.id}`] : [`name:${nameKey(recipe.name)}`, ...(recipe.id ? [`id:${recipe.id}`] : [])]
    const twice = claims.some(c => taken.has(c))
    claims.forEach(c => taken.add(c))
    if (twice) return { key, recipe, existing, matchedBy, status: 'duplicate' }

    if (!existing) return { key, recipe, status: 'new' }
    return { key, recipe, existing, matchedBy, status: sameContent(replaced(existing, recipe), existing) ? 'same' : 'conflict' }
  })
}

/** Same recipe, as far as an import is concerned. */
export const sameContent = (a: Dish, b: Dish) => JSON.stringify(toPortable(a)) === JSON.stringify(toPortable(b))

/** The file's version: everything it says goes, what it leaves out stays. */
function replaced(dish: Dish, recipe: ReadRecipe): Dish {
  return { ...dish, ...recipe.content }
}

/** The library's version, with the file filling what is empty. Tags add up, and a new note goes after the old. */
function merged(dish: Dish, { content: c }: ReadRecipe): Dish {
  const fill = <T,>(mine: T[] | undefined, theirs: T[] | undefined): T[] => (mine?.length ? mine : theirs ?? [])
  const takesIngredients = !dish.ingredients?.length && !!c.ingredients?.length
  const mine = dish.notes?.trim() ?? ''
  const theirs = c.notes?.trim() ?? ''
  return {
    ...dish,
    protein: fill(dish.protein, c.protein),
    carb: fill(dish.carb, c.carb),
    cuisine: dish.cuisine && dish.cuisine !== 'övrigt' ? dish.cuisine : c.cuisine ?? 'övrigt',
    type: fill(dish.type, c.type),
    tags: [...new Set([...(dish.tags ?? []), ...(c.tags ?? [])])],
    preferredMonths: fill(dish.preferredMonths, c.preferredMonths),
    recipeUrl: dish.recipeUrl?.trim() ? dish.recipeUrl : c.recipeUrl ?? '',
    imageUrl: dish.imageUrl?.trim() ? dish.imageUrl : c.imageUrl,
    yieldUnit: dish.yieldUnit?.trim() || !takesIngredients ? dish.yieldUnit : c.yieldUnit,
    ingredients: fill(dish.ingredients, c.ingredients),
    instructions: fill(dish.instructions, c.instructions),
    notes: !theirs || mine.includes(theirs) ? dish.notes ?? '' : theirs.includes(mine) ? theirs : `${mine}\n\n${theirs}`,
  }
}

function created(recipe: ReadRecipe, id: string, name: string): Dish {
  return {
    protein: [], carb: [], cuisine: 'övrigt', type: [], tags: [], recipeUrl: '',
    ingredients: [], instructions: [], notes: '', preferredMonths: [],
    ...recipe.content, id, name, cookingHistory: [],
  }
}

/** "Butter chicken" → "Butter chicken (variant)", "… (variant 2)" and so on. */
export function variantName(name: string, taken: Set<string>): string {
  const base = name.replace(/\s*\(variant(?: \d+)?\)$/i, '').trim()
  for (let n = 1; ; n++) {
    const candidate = `${base} (variant${n > 1 ? ` ${n}` : ''})`
    if (!taken.has(nameKey(candidate))) return candidate
  }
}

export interface ImportChange {
  label: string
  /** Something in the library goes away. */
  loses: boolean
}

/** What a choice does to the library's recipe, field by field. */
export function importChanges(item: ImportItem, choice: 'replace' | 'merge'): ImportChange[] {
  const before = item.existing
  if (!before) return []
  const after = choice === 'replace' ? replaced(before, item.recipe) : merged(before, item.recipe)
  const a = toPortable(before)
  const b = toPortable(after)
  const out: ImportChange[] = []
  if (a.name !== b.name) out.push({ label: `Byter namn till ${b.name}`, loses: false })
  for (const [key, label] of [['ingredients', 'Ingredienser'], ['instructions', 'Steg']] as const) {
    if (JSON.stringify(a[key]) === JSON.stringify(b[key]) && (key !== 'ingredients' || a.portions === b.portions)) continue
    const [from, to] = [a[key].length, b[key].length]
    out.push({ label: from === to ? `${label}: ${to}, ändrade` : `${label}: ${from} → ${to}`, loses: to < from })
  }
  for (const [key, label] of [
    ['yieldUnit', 'Receptet ger'], ['protein', 'Protein'], ['carb', 'Kolhydrat'], ['cuisine', 'Kök'], ['type', 'Typ'], ['tags', 'Taggar'],
    ['preferredMonths', 'Säsong'], ['recipeUrl', 'Länk'], ['imageUrl', 'Bild'], ['notes', 'Anteckningar'],
  ] as const) {
    if (JSON.stringify(a[key] ?? '') === JSON.stringify(b[key] ?? '')) continue
    const empty = !b[key]?.length
    out.push({ label: empty ? `${label} tas bort` : label, loses: empty })
  }
  return out
}

export interface ImportDecision {
  item: ImportItem
  choice: ImportChoice
  /** Name for a variant. */
  name?: string
}

/** The recipes to add and to change. `dishes` is the library as it is now (it may have synced since the plan). */
export function resolveImport(decisions: ImportDecision[], dishes: Dish[]): { added: Dish[]; updated: Dish[] } {
  const added: Dish[] = []
  const updated: Dish[] = []
  for (const { item: { recipe, existing }, choice, name } of decisions) {
    if (choice === 'skip') continue
    const current = existing && dishes.find(d => d.id === existing.id)
    if (choice === 'variant') added.push(created(recipe, uuid(), name?.trim() || recipe.name || existing?.name || ''))
    else if (current) updated.push((choice === 'replace' ? replaced : merged)(current, recipe))
    else {
      // New here (or deleted since the plan). Its id is kept, so the file can be imported again as an update.
      const free = recipe.id && !dishes.some(d => d.id === recipe.id) && !added.some(d => d.id === recipe.id)
      added.push(created(recipe, free ? recipe.id! : uuid(), recipe.name || existing?.name || ''))
    }
  }
  return { added, updated }
}

/** The importable fields of a dish, as a patch. */
export const contentOf = (d: Dish) => Object.fromEntries(CONTENT_KEYS.map(k => [k, d[k]])) as unknown as Content
