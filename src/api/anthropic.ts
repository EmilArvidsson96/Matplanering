/** Anthropic API — calls the Messages API directly from the browser. */

import type { AiFeature, AiModel, AppSettings, Dish, RecipeImprovement, ShopId, ShoppingCategory, ShoppingItem } from '../types'
import { CATEGORY_ORDER, CATEGORY_LABELS } from '../data/categories'
import { LEX_BY_NAME } from '../data/ingredientLexicon'
import { recordAiUsage } from '../store/aiUsage'
import { modelRecord } from '../store/aiMemory'
import { pickModel } from '../utils/modelTest'

const MODEL_IDS: Record<AiModel, string> = {
  haiku: 'claude-haiku-4-5',
  sonnet: 'claude-sonnet-4-6',
  opus: 'claude-opus-4-7',
}

const ANTHROPIC_HEADERS = (apiKey: string) => ({
  'x-api-key': apiKey,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true',
  'content-type': 'application/json',
})

/** Shared error extraction for non-2xx responses. */
async function apiError(res: Response): Promise<Error> {
  let detail = res.status.toString()
  try {
    const err = await res.json() as { error?: { message?: string } }
    if (err.error?.message) detail += ' — ' + err.error.message
  } catch { /* ignore */ }
  return new Error(`Anthropic-anrop misslyckades: ${detail}`)
}

interface ToolDef { name: string; description: string; input_schema: unknown }

interface ToolCall {
  feature: AiFeature
  apiKey: string
  model: string
  maxTokens: number
  system: string
  tool: ToolDef
  /** The user message: text, or content blocks (images + text). */
  content: string | unknown[]
  /** Rows, items or images the call covers (for the usage log). */
  items?: number
  store?: ShopId
}

/**
 * Models that reject a forced tool call (a 400). They get the tool's schema
 * as a structured JSON answer instead, with thinking off ("between_tools" is
 * Sonnet 5.5's thinking-off setting), like the forced calls on the others.
 */
const NO_FORCED_TOOL = new Set(['claude-sonnet-5-5'])

/** A tool schema as structured outputs accept it: every object closed, no numeric or length limits, unions as anyOf. */
function strictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema)) {
    if (['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems'].includes(k)) continue
    out[k] = k === 'properties' && v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([name, p]) => [name, strictSchema(p)]))
      : strictSchema(v)
  }
  if (Array.isArray(out.type)) {
    out.anyOf = (out.type as string[]).map(type => ({ type }))
    delete out.type
  }
  if (out.type === 'object') out.additionalProperties = false
  return out
}

function requestBody(c: ToolCall): Record<string, unknown> {
  const messages = [{ role: 'user', content: c.content }]
  if (NO_FORCED_TOOL.has(c.model)) {
    return {
      model: c.model,
      max_tokens: c.maxTokens,
      system: `${c.system}\n\nSvara med JSON enligt schemat. ${c.tool.description}`,
      thinking: { type: 'between_tools' },
      output_config: { format: { type: 'json_schema', schema: strictSchema(c.tool.input_schema) } },
      messages,
    }
  }
  return {
    model: c.model,
    max_tokens: c.maxTokens,
    system: c.system,
    tools: [c.tool],
    tool_choice: { type: 'tool', name: c.tool.name },
    messages,
  }
}

/**
 * One forced tool call to the Messages API (or a structured JSON answer, see
 * NO_FORCED_TOOL). Every call is logged with its token counts
 * (ai-usage/YYYY-MM.json in the data repo), failures included.
 * Returns the tool input, or undefined when the model gave none.
 */
async function callTool<T>(c: ToolCall): Promise<T | undefined> {
  const started = Date.now()
  const base = { feature: c.feature, store: c.store, model: c.model, items: c.items }
  let res: Response
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: ANTHROPIC_HEADERS(c.apiKey),
      body: JSON.stringify(requestBody(c)),
      // A call that never answers would leave whatever waits for it (a store job, a spinner) stuck:
      // allow about as long as the longest answer takes to write.
      signal: AbortSignal.timeout(Math.max(60_000, c.maxTokens * 30)),
    })
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'TimeoutError'
    const err = timedOut ? new Error('AI:n svarade inte i tid') : e
    recordAiUsage({ ...base, error: err instanceof Error ? err.message : String(err), ms: Date.now() - started })
    throw err
  }
  if (!res.ok) {
    const err = await apiError(res)
    recordAiUsage({ ...base, error: err.message, ms: Date.now() - started })
    throw err
  }
  const data = await res.json() as {
    content: Array<{ type: string; name?: string; input?: unknown; text?: string }>
    stop_reason?: string
    usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
  }
  recordAiUsage({
    ...base,
    input: data.usage?.input_tokens,
    output: data.usage?.output_tokens,
    cacheWrite: data.usage?.cache_creation_input_tokens,
    cacheRead: data.usage?.cache_read_input_tokens,
    ms: Date.now() - started,
    stopReason: data.stop_reason && data.stop_reason !== (NO_FORCED_TOOL.has(c.model) ? 'end_turn' : 'tool_use') ? data.stop_reason : undefined,
  })
  if (NO_FORCED_TOOL.has(c.model)) {
    // A refusal or a cut-off answer may not be valid JSON; the callers then fall back as for no answer.
    const text = data.content.find(b => b.type === 'text')?.text
    try { return text ? JSON.parse(text) as T : undefined } catch { return undefined }
  }
  return data.content.find(b => b.type === 'tool_use' && b.name === c.tool.name)?.input as T | undefined
}

// ── Result cache ──────────────────────────────────────────────────────────
// Persists the last result per recipe per tool in localStorage so reopening
// a tool reuses the previous answer instead of making another paid API call.
// The cache key includes a hash of the exact inputs sent to the model, so an
// edited recipe automatically misses and re-fetches.

/** FNV-1a hash → short base36 string. Stable across reloads. */
function hashInputs(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

interface CacheEnvelope<T> { hash: string; data: T }

function readCache<T>(key: string, hash: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const env = JSON.parse(raw) as CacheEnvelope<T>
    return env.hash === hash ? env.data : null
  } catch {
    return null
  }
}

function writeCache<T>(key: string, hash: string, data: T): void {
  try {
    localStorage.setItem(key, JSON.stringify({ hash, data } satisfies CacheEnvelope<T>))
  } catch {
    /* quota / disabled storage — caching is best-effort */
  }
}

const CATEGORIES: ShoppingCategory[] = CATEGORY_ORDER
const CATEGORY_GUIDE = CATEGORY_ORDER.map(c => `${c} = ${CATEGORY_LABELS[c]}`).join(', ')

export interface AiMerge {
  itemIds: string[]
  name: string
  category: ShoppingCategory
}

export interface AiRecategorization {
  itemId: string
  category: ShoppingCategory
}

export interface AiTranslation {
  itemId: string
  name: string
}

export interface AiCleanupResult {
  merges: AiMerge[]
  recategorizations: AiRecategorization[]
  translations: AiTranslation[]
}

const CLEANUP_TOOL = {
  name: 'submit_cleanup',
  description: 'Lämna in föreslagna ändringar för inköpslistan.',
  input_schema: {
    type: 'object',
    properties: {
      merges: {
        type: 'array',
        description: 'Grupper av varor som egentligen är samma produkt och bör slås ihop.',
        items: {
          type: 'object',
          properties: {
            itemIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'ID:n för de varor som ska slås ihop (minst 2).',
            },
            name: { type: 'string', description: 'Det gemensamma namnet på svenska.' },
            category: { type: 'string', enum: CATEGORIES },
          },
          required: ['itemIds', 'name', 'category'],
        },
      },
      recategorizations: {
        type: 'array',
        description: 'Varor i kategorin "övrigt" som bör flyttas till en mer passande kategori.',
        items: {
          type: 'object',
          properties: {
            itemId: { type: 'string' },
            category: { type: 'string', enum: CATEGORIES },
          },
          required: ['itemId', 'category'],
        },
      },
      translations: {
        type: 'array',
        description: 'Varor med engelska namn som bör översättas till svenska.',
        items: {
          type: 'object',
          properties: {
            itemId: { type: 'string' },
            name: { type: 'string', description: 'Det svenska namnet.' },
          },
          required: ['itemId', 'name'],
        },
      },
    },
    required: ['merges', 'recategorizations', 'translations'],
  },
} as const

const SYSTEM_PROMPT = () => `Du är en assistent som städar en svensk inköpslista. Du får en lista med varor (med id, namn, mängd, enhet och kategori) och ska föreslå tre sorters ändringar:

1. merges: Hitta varor som egentligen är samma produkt men inte slogs ihop automatiskt (t.ex. olika stavning, synonymer, en med och en utan beskrivande ord). Slå ENDAST ihop varor som verkligen är samma sak att köpa. Slå inte ihop olika produkter (t.ex. "färsk lax" och "rökt lax" är olika).
2. recategorizations: För varor som ligger i fel kategori eller i "övrigt", välj den kategori där varan ligger i en ICA-butik. Kategorierna följer ICA:s varugrupper: ${CATEGORY_GUIDE}. Konserver, torra kryddor, oljor, såser, buljong, pasta, ris och bakvaror är skafferi. Frysta varor är djupfryst. Korv, skinka, bacon, hummus och färdigmat är chark.
3. translations: Översätt eventuella engelska varunamn till svenska.

Var konservativ – föreslå bara ändringar du är säker på. Returnera tomma listor om inget behöver ändras.`

export async function cleanupShoppingList(
  items: ShoppingItem[],
  settings: AppSettings,
): Promise<AiCleanupResult> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  }

  const payload = items.map(i => ({
    id: i.id,
    name: i.name,
    amount: i.amount,
    unit: i.unit,
    category: i.category,
  }))

  const result = await callTool<Partial<AiCleanupResult>>({
    feature: 'cleanup',
    apiKey,
    model: MODEL_IDS[settings.aiModel ?? 'haiku'],
    maxTokens: 4096,
    system: SYSTEM_PROMPT(),
    tool: CLEANUP_TOOL,
    content: `Här är inköpslistan:\n${JSON.stringify(payload)}`,
    items: items.length,
  })
  if (!result) {
    throw new Error('AI returnerade inget giltigt svar.')
  }

  const validCat = (c: unknown): c is ShoppingCategory =>
    typeof c === 'string' && (CATEGORIES as string[]).includes(c)

  return {
    merges: (result.merges ?? []).filter(
      m => Array.isArray(m.itemIds) && m.itemIds.length >= 2 && validCat(m.category),
    ),
    recategorizations: (result.recategorizations ?? []).filter(
      r => typeof r.itemId === 'string' && validCat(r.category),
    ),
    translations: (result.translations ?? []).filter(
      t => typeof t.itemId === 'string' && typeof t.name === 'string' && t.name.trim() !== '',
    ),
  }
}

// ════════════════════════════════════════════════════════════════════════
// Receipt-based price calibration
// ════════════════════════════════════════════════════════════════════════

export interface ReceiptImage {
  mediaType: string   // e.g. "image/jpeg"
  data: string        // base64, no data-URL prefix
}

export interface CalibrationProposal {
  name: string          // lexicon canonical name
  oldCostPerKg: number
  newCostPerKg: number
  kind: 'direct' | 'related'
  reason: string
}

const CALIBRATION_TOOL = {
  name: 'submit_calibration',
  description: 'Lämna in föreslagna prisjusteringar (SEK/kg) för ingredienser baserat på kvittot.',
  input_schema: {
    type: 'object',
    properties: {
      calibrations: {
        type: 'array',
        description: 'Föreslagna nya priser per kg för ingredienser i lexikonet.',
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Exakt kanoniskt namn från ingredienslexikonet.',
            },
            newCostPerKg: {
              type: 'number',
              description: 'Föreslaget nytt pris i SEK per kg ätbar vara.',
            },
            kind: {
              type: 'string',
              enum: ['direct', 'related'],
              description: '"direct" = avläst direkt från kvittot. "related" = härledd relativt från en avläst vara.',
            },
            reason: {
              type: 'string',
              description: 'Kort motivering på svenska (vilken kvittorad / vilket samband).',
            },
          },
          required: ['name', 'newCostPerKg', 'kind', 'reason'],
        },
      },
    },
    required: ['calibrations'],
  },
} as const

const CALIBRATION_SYSTEM_PROMPT = `Du är en assistent som kalibrerar prisuppskattningar för ingredienser utifrån foton på matkvitton. Du får en eller flera bilder på kvitton samt en lista över ingredienser i appens lexikon med deras nuvarande uppskattade pris (SEK/kg).

Din uppgift:
1. Läs av varor och priser från kvittona. Räkna om till pris per kg ätbar vara (ta hänsyn till förpackningsvikt/antal/styckpris och eventuell rabatt). Bortse från pant, påsar och icke-livsmedel.
2. För varje vara du säkert kan koppla till en post i lexikonet: föreslå ett nytt costPerKg med kind="direct".
3. Kalibrera även NÄRLIGGANDE ingredienser som inte stod på kvittot, med kind="related". Bevara de RELATIVA prisförhållandena i lexikonet i stället för att kopiera absolutpriset:
   - Nästan identiska varor får ungefär samma pris (t.ex. kycklingbuljong → oxbuljong, grönsaksbuljong).
   - Olika kvalitet/styckdetalj justeras proportionellt: om "Entrecôte" ändras med faktor x, flytta "Biff", "Högrev" m.fl. med samma riktning men behåll deras inbördes prisnivå (de blir alltså inte samma pris).
   - Justera bara varor där sambandet är tydligt och rimligt.
4. Var konservativ. Föreslå inget om du är osäker. Returnera en tom lista om kvittot inte ger användbar information.

Använd EXAKTA kanoniska namn från listan. Priser är i svenska kronor per kg.`

export async function calibrateFromReceipts(
  images: ReceiptImage[],
  settings: AppSettings,
): Promise<CalibrationProposal[]> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  }
  if (images.length === 0) {
    throw new Error('Ladda upp minst en bild på ett kvitto.')
  }

  const overrides = settings.costOverrides ?? {}
  const lexPayload = [...LEX_BY_NAME.values()].map(e => ({
    name: e.name,
    costPerKg: overrides[e.name] ?? e.costPerKg,
  }))

  const content: unknown[] = images.map(img => ({
    type: 'image',
    source: { type: 'base64', media_type: img.mediaType, data: img.data },
  }))
  content.push({
    type: 'text',
    text: `Här är ingredienslexikonet (namn + nuvarande pris SEK/kg):\n${JSON.stringify(lexPayload)}`,
  })

  const input = await callTool<{ calibrations?: unknown[] }>({
    feature: 'calibrate',
    apiKey,
    model: MODEL_IDS[settings.calibrationModel ?? 'sonnet'],
    maxTokens: 8192,
    system: CALIBRATION_SYSTEM_PROMPT,
    tool: CALIBRATION_TOOL,
    content,
    items: images.length,
  })
  if (!input) {
    throw new Error('AI returnerade inget giltigt svar.')
  }

  const raw = input.calibrations ?? []
  const proposals: CalibrationProposal[] = []
  for (const c of raw) {
    if (typeof c !== 'object' || c === null) continue
    const { name, newCostPerKg, kind, reason } = c as Record<string, unknown>
    const entry = typeof name === 'string' ? LEX_BY_NAME.get(name) : undefined
    if (!entry) continue
    if (typeof newCostPerKg !== 'number' || !isFinite(newCostPerKg) || newCostPerKg <= 0) continue
    const oldCostPerKg = overrides[entry.name] ?? entry.costPerKg
    proposals.push({
      name: entry.name,
      oldCostPerKg,
      newCostPerKg: Math.round(newCostPerKg),
      kind: kind === 'related' ? 'related' : 'direct',
      reason: typeof reason === 'string' ? reason : '',
    })
  }
  return proposals
}

// ════════════════════════════════════════════════════════════════════════
// Split instructions into clearer step-by-step (Haiku)
// ════════════════════════════════════════════════════════════════════════

const SPLIT_TOOL = {
  name: 'submit_steps',
  description: 'Lämna in de omarbetade instruktionsstegen, ett steg per element, i rätt ordning.',
  input_schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        description: 'De nya stegen i ordning. Varje element är texten för ETT steg.',
        items: { type: 'string' },
      },
    },
    required: ['steps'],
  },
} as const

const SPLIT_SYSTEM_PROMPT = `Du är en assistent som gör matrecept lättare att följa. Du får ett recepts nuvarande instruktioner och ska dela upp dem i tydliga steg-för-steg-instruktioner på korrekt, naturlig svenska.

Regler:
1. Varje steg ska beskriva EN handling (eller några få nära sammanhängande). Dela upp steg som klämmer in flera moment i ett.
2. Skriv all text på korrekt, idiomatisk svenska. Översätt allt som är på annat språk (t.ex. engelska eller maskinöversatt text) till naturlig svenska. Lämna inga engelska ord kvar (t.ex. "stir fry" → "woka"/"stek hastigt", "Tbsp" → "msk", "tsp" → "tsk").
3. Rätta stavfel, särskrivningar och klumpiga maskinöversättningar (t.ex. "Blansera" → "Blanchera", "Dräner vattnet" → "Häll av vattnet"/"Låt rinna av", "sprida den väl" → "fördela den jämnt"). Använd svenska citattecken och korrekt typografi.
3b. Stavning och grammatik MÅSTE vara helt korrekt svenska. Hitta inte på eller förvräng ord – t.ex. heter det "spenat"/"babyspenat" (INTE "sperinat"), "sötpotatisstärkelse" och "nötköttet" (INTE "nötköttets"). Använd rätt genus och bestämd form ("den gula löken", "den rostade sesamoljan"). Om du är osäker på hur en ingrediens stavas, använd exakt namnet från den medskickade ingredienslistan. Läs igenom varje ord och verifiera stavningen innan du svarar.
4. Ändra INTE innehållet i sak: lägg inte till nya moment, ingredienser, mängder eller tider, och ta inte bort information. Du översätter, rättar språket, omformulerar och delar upp – inget annat.
5. När ett steg nämner en ingrediens som finns i den medskickade ingredienslistan, använd EXAKT det namn och den stavning som står i listan, så att mängder kan kopplas automatiskt.
6. Håll varje steg kort och konkret. Slå ihop bara om ett steg blivit meningslöst kort på egen hand.
7. Behåll den logiska ordningen.

Returnera den fullständiga listan med steg.`

function splitPayload(dish: Dish) {
  return {
    name: dish.name,
    ingredients: dish.ingredients.map(i => i.name),
    instructions: (dish.instructions ?? []).map(s => s.text).filter(t => t.trim()),
  }
}

/** Hash of the inputs the split tool sends — stored with the result on the dish. */
export function splitInputHash(dish: Dish): string {
  return hashInputs(JSON.stringify(splitPayload(dish)))
}

export async function splitInstructions(
  dish: Dish,
  settings: AppSettings,
  opts: { force?: boolean } = {},
): Promise<string[]> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  }
  const steps = (dish.instructions ?? []).map(s => s.text).filter(t => t.trim())
  if (steps.length === 0) {
    throw new Error('Receptet har inga instruktioner att dela upp.')
  }

  const payload = splitPayload(dish)

  // v3: split now uses Sonnet (was Haiku) for more accurate Swedish — bump the
  // version so results cached under the old model/prompt are regenerated.
  const cacheKey = `mp_ai_split_v3_${dish.id}`
  const hash = splitInputHash(dish)
  if (!opts.force) {
    // Result saved on the recipe (synced to every device) wins over the local cache.
    const saved = dish.ai?.split?.hash === hash ? dish.ai.split.steps : readCache<string[]>(cacheKey, hash)
    if (saved) {
      recordAiUsage({ feature: 'split', saved: true, items: 1 })
      return saved
    }
  }

  const input = await callTool<{ steps?: unknown }>({
    feature: 'split',
    apiKey,
    model: MODEL_IDS.sonnet,
    maxTokens: 8192,
    system: SPLIT_SYSTEM_PROMPT,
    tool: SPLIT_TOOL,
    content: `Här är receptet:\n${JSON.stringify(payload)}`,
    items: 1,
  })
  if (!input) {
    throw new Error('AI returnerade inget giltigt svar.')
  }

  const raw = input.steps
  if (!Array.isArray(raw)) {
    throw new Error('AI returnerade inget giltigt svar.')
  }
  const result = raw
    .filter((s): s is string => typeof s === 'string')
    .map(s => s.trim())
    .filter(s => s !== '')
  writeCache(cacheKey, hash, result)
  return result
}

// ════════════════════════════════════════════════════════════════════════
// Split a recipe into its parts (delmoment)
// ════════════════════════════════════════════════════════════════════════

const PARTS_TOOL = {
  name: 'submit_parts',
  description: 'Lämna in receptets delmoment.',
  input_schema: {
    type: 'object',
    properties: {
      parts: {
        type: 'array',
        description: 'Delmomenten i den ordning de lagas. Tom lista om receptet inte består av separata delar.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Kort vardagligt namn med stor begynnelsebokstav, t.ex. "Gurksallad", "Hoisinkyckling", "Sås".' },
            ingredients: { type: 'array', items: { type: 'integer' }, description: 'Numren på ingredienserna som hör till delmomentet.' },
            steps: { type: 'array', items: { type: 'integer' }, description: 'Numren på stegen som hör till delmomentet.' },
          },
          required: ['name', 'ingredients', 'steps'],
        },
      },
    },
    required: ['parts'],
  },
} as const

const PARTS_SYSTEM = `Du delar upp recept i delmoment för en svensk matplaneringsapp. Ett delmoment är en del av rätten som lagas för sig och som man skulle kunna byta mot en annan, t.ex. "Hoisinkyckling med gurksallad" → "Hoisinkyckling" och "Gurksallad", eller "Fiskgratäng med potatismos" → "Fiskgratäng" och "Potatismos".
Regler:
1. 2–4 delmoment, och bara om receptet verkligen består av separata delar. Annars en tom lista.
2. Varje ingrediens och varje steg hör till högst ett delmoment. Det som används i flera delar eller bara till servering (salt, olja, ris att servera till) kan lämnas utan.
3. Använd ingrediensernas och stegens nummer exakt som de står.`

export interface AiRecipePart { name: string; ingredients: number[]; steps: number[] }

/** The recipe's parts as the AI sees them (indexes into its ingredients and steps). */
export async function splitRecipeIntoParts(dish: Dish, settings: AppSettings): Promise<AiRecipePart[]> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  if (dish.ingredients.length < 2) throw new Error('Receptet har för få ingredienser att dela upp.')
  const content = [
    `Recept: ${dish.name}`,
    'Ingredienser:',
    ...dish.ingredients.map((i, n) => `${n + 1}. ${i.amount ? `${i.amount} ${i.unit} ` : ''}${i.name}`),
    'Steg:',
    ...(dish.instructions ?? []).map((s, n) => `${n + 1}. ${s.text}`),
  ].join('\n')
  const r = await callTool<{ parts?: unknown }>({
    feature: 'parts',
    apiKey,
    model: MODEL_IDS[settings.aiModel ?? 'haiku'],
    maxTokens: 2048,
    system: PARTS_SYSTEM,
    tool: PARTS_TOOL,
    content,
    items: 1,
  })
  if (!r || !Array.isArray(r.parts)) throw new Error('AI returnerade inget giltigt svar.')
  const nums = (v: unknown, max: number) => Array.isArray(v)
    ? [...new Set(v.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= max).map(n => n - 1))]
    : []
  return r.parts
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as { name?: unknown }).name === 'string')
    .map(p => ({
      name: String(p.name).trim(),
      ingredients: nums(p.ingredients, dish.ingredients.length),
      steps: nums(p.steps, (dish.instructions ?? []).length),
    }))
    .filter(p => p.name && p.ingredients.length > 0)
}

// ════════════════════════════════════════════════════════════════════════
// Recipe improvement suggestions (Sonnet)
// ════════════════════════════════════════════════════════════════════════

export type { RecipeImprovement }

const IMPROVE_TOOL = {
  name: 'submit_improvements',
  description: 'Lämna in konkreta förbättringsförslag för receptet.',
  input_schema: {
    type: 'object',
    properties: {
      improvements: {
        type: 'array',
        description: 'Lista med fristående förbättringsförslag. Varje förslag ska gå att lägga till var för sig.',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Kort rubrik (några ord).' },
            detail: { type: 'string', description: 'Själva förslaget, en eller två meningar, formulerat så att det kan läggas till som en anteckning i receptet.' },
            category: {
              type: 'string',
              description: 'Typ av förbättring, t.ex. "smak", "teknik", "hälsa", "tid" eller "tillbehör".',
            },
          },
          required: ['title', 'detail', 'category'],
        },
      },
    },
    required: ['improvements'],
  },
} as const

const IMPROVE_SYSTEM_PROMPT = `Du är en erfaren kock som ger konkreta, valbara förbättringsförslag för ett matrecept. Du får receptets namn, ingredienser (med mängder), instruktioner, ev. anteckningar samt kategorisering (kök, typ, taggar).

Ge 3–6 fristående förslag som höjer rätten. Varje förslag ska:
- vara konkret och direkt användbart (inte vagt som "krydda mer").
- gälla EN sak, så att användaren kan välja att lägga till ett eller flera oberoende av varandra.
- formuleras på samma språk som receptet, så att det kan klistras in som en anteckning.

Variera gärna mellan smak, teknik, hälsosammare alternativ, tidsbesparing och passande tillbehör/garnering. Respektera receptets karaktär och eventuella taggar (t.ex. lågfett, barnvänlig). Hitta inte på att receptet innehåller saker det inte gör.`

export async function suggestRecipeImprovements(
  dish: Dish,
  settings: AppSettings,
  opts: { force?: boolean } = {},
): Promise<RecipeImprovement[]> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  }

  const payload = {
    name: dish.name,
    cuisine: dish.cuisine,
    type: dish.type,
    tags: dish.tags,
    ingredients: dish.ingredients.map(i => ({ name: i.name, amount: i.amount, unit: i.unit })),
    instructions: (dish.instructions ?? []).map(s => s.text),
    notes: dish.notes ?? '',
  }

  const cacheKey = `mp_ai_improve_v1_${dish.id}`
  const hash = hashInputs(JSON.stringify(payload))
  if (!opts.force) {
    // Suggestions saved on the recipe are kept even after notes change (e.g.
    // when some of them were added), so they're always available again.
    const saved = dish.ai?.improvements?.items?.length ? dish.ai.improvements.items : readCache<RecipeImprovement[]>(cacheKey, hash)
    if (saved) {
      recordAiUsage({ feature: 'improve', saved: true, items: 1 })
      return saved
    }
  }

  const input = await callTool<{ improvements?: unknown[] }>({
    feature: 'improve',
    apiKey,
    model: MODEL_IDS.sonnet,
    maxTokens: 4096,
    system: IMPROVE_SYSTEM_PROMPT,
    tool: IMPROVE_TOOL,
    content: `Här är receptet:\n${JSON.stringify(payload)}`,
    items: 1,
  })
  if (!input) {
    throw new Error('AI returnerade inget giltigt svar.')
  }

  const raw = input.improvements ?? []
  const improvements: RecipeImprovement[] = []
  for (const c of raw) {
    if (typeof c !== 'object' || c === null) continue
    const { title, detail, category } = c as Record<string, unknown>
    if (typeof title !== 'string' || typeof detail !== 'string') continue
    if (title.trim() === '' || detail.trim() === '') continue
    improvements.push({
      title: title.trim(),
      detail: detail.trim(),
      category: typeof category === 'string' && category.trim() !== '' ? category.trim() : 'förslag',
    })
  }
  writeCache(cacheKey, hash, improvements)
  return improvements
}

// ════════════════════════════════════════════════════════════════════════
// Recipe extraction from arbitrary web pages (fallback when no parser works)
// ════════════════════════════════════════════════════════════════════════

export interface AiRecipeExtraction {
  title?: string
  servings?: number
  ingredients: string[]
  instructions: string[]
  ingredientSelector?: string
  instructionSelector?: string
  titleSelector?: string
  servingsSelector?: string
}

const RECIPE_EXTRACT_TOOL = {
  name: 'submit_recipe',
  description: 'Lämna in receptet som hittades på sidan samt CSS-selektorer för att hitta det igen.',
  input_schema: {
    type: 'object',
    properties: {
      found: { type: 'boolean', description: 'false om sidan inte innehåller något recept.' },
      title: { type: 'string', description: 'Receptets namn, exakt som på sidan.' },
      servings: { type: 'integer', description: 'Antal portioner receptet är skrivet för (gissa 4 om det inte anges).' },
      ingredients: {
        type: 'array',
        items: { type: 'string' },
        description: 'Varje ingrediensrad ordagrant som den står på sidan, med mängd och enhet (t.ex. "2 dl grädde"). Ta inte med rubriker.',
      },
      instructions: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tillagningsstegen ordagrant från sidan, ett steg per element.',
      },
      ingredientSelector: {
        type: 'string',
        description: 'CSS-selektor för document.querySelectorAll där VARJE träff är exakt en ingrediensrad (t.ex. ".recipe-ingredients li"). Om alla ingredienser ligger i ett och samma element åtskilda av <br>, välj det elementet.',
      },
      instructionSelector: {
        type: 'string',
        description: 'CSS-selektor där varje träff är ett tillagningssteg (eller ett element som innehåller alla steg som stycken).',
      },
      titleSelector: { type: 'string', description: 'CSS-selektor för receptets rubrik.' },
      servingsSelector: { type: 'string', description: 'CSS-selektor för elementet som anger antal portioner, om sådant finns.' },
    },
    required: ['found', 'ingredients', 'instructions', 'ingredientSelector'],
  },
} as const

const RECIPE_EXTRACT_SYSTEM = `Du extraherar recept från HTML för en svensk matplaneringsapp. Du får förenklad HTML (skript och stilar borttagna, bara attributen class, id och itemprop kvar).

1. Hitta receptet på sidan: titel, antal portioner, ingredienser och tillagningssteg. Skriv av texten ordagrant – översätt eller ändra inget.
2. Ange också CSS-selektorer som appen kan använda för att hämta samma delar från andra recept på SAMMA webbplats utan din hjälp. Selektorerna ska därför vara generella för sajtens mall:
   - Använd stabila klassnamn, id:n eller itemprop som beskriver innehållet (t.ex. "ingredient", "instructions", "recipe").
   - Undvik :nth-child, autogenererade hash-klasser (t.ex. "css-1x2y3z", "sc-abc123") och id:n som innehåller receptets namn eller nummer.
   - Ingrediensselektorn måste matcha ingrediensraderna och inget annat (inga rubriker, inga knappar).
3. Om sidan inte innehåller något recept, sätt found=false och lämna tomma listor.`

/** Strips a page down to the markup that matters for finding a recipe. */
function simplifyHtmlForAi(html: string, maxChars = 90_000): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, style, noscript, svg, iframe, link, meta, img, picture, video, source, form, button, input, select, textarea, template')
    .forEach(el => el.remove())
  doc.querySelectorAll('*').forEach(el => {
    for (const attr of [...el.attributes]) {
      if (!['class', 'id', 'itemprop'].includes(attr.name)) el.removeAttribute(attr.name)
    }
  })
  // Drop HTML comments
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT)
  const comments: Node[] = []
  while (walker.nextNode()) comments.push(walker.currentNode)
  comments.forEach(c => c.parentNode?.removeChild(c))

  const compact = (s: string) => s.replace(/\s+/g, ' ').replace(/> </g, '><').trim()
  let out = compact(doc.body.innerHTML)
  if (out.length > maxChars) {
    // Prefer the main content area if the page is huge
    const main = doc.querySelector('main, article, [role="main"]')
    if (main) out = compact(main.outerHTML)
  }
  if (out.length > maxChars) {
    // Centre the window on the ingredient section if we can find it
    const idx = out.search(/ingrediens|ingredient|zutaten|ingrédients/i)
    const start = idx > maxChars / 3 ? idx - Math.floor(maxChars / 3) : 0
    out = out.slice(start, start + maxChars)
  }
  return out
}

export async function extractRecipeWithAi(
  url: string,
  html: string,
  settings: AppSettings,
): Promise<AiRecipeExtraction> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Kunde inte tolka receptet på sidan. Lägg till en Anthropic API-nyckel under Inställningar så kan AI tolka okända sajter.')
  }

  const r = await callTool<Partial<AiRecipeExtraction> & { found?: boolean }>({
    feature: 'recipe',
    apiKey,
    model: MODEL_IDS[settings.aiModel ?? 'haiku'],
    maxTokens: 8192,
    system: RECIPE_EXTRACT_SYSTEM,
    tool: RECIPE_EXTRACT_TOOL,
    content: `URL: ${url}\n\nHTML:\n${simplifyHtmlForAi(html)}`,
    items: 1,
  })
  if (!r) throw new Error('AI returnerade inget giltigt svar.')

  const strList = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim()) : []
  const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  const ingredients = strList(r.ingredients)
  if (r.found === false || ingredients.length === 0) {
    throw new Error('Hittade inget recept på sidan (inte ens med AI).')
  }

  return {
    title: optStr(r.title),
    servings: typeof r.servings === 'number' && r.servings > 0 ? Math.round(r.servings) : undefined,
    ingredients,
    instructions: strList(r.instructions),
    ingredientSelector: optStr(r.ingredientSelector),
    instructionSelector: optStr(r.instructionSelector),
    titleSelector: optStr(r.titleSelector),
    servingsSelector: optStr(r.servingsSelector),
  }
}

const RECIPE_TEXT_TOOL = {
  name: 'submit_recipe',
  description: 'Lämna in receptet som finns i den inklistrade texten.',
  input_schema: {
    type: 'object',
    properties: {
      found: { type: 'boolean', description: 'false om texten inte innehåller något recept.' },
      title: { type: 'string', description: 'Receptets namn, exakt som i texten.' },
      servings: { type: 'integer', description: 'Antal portioner receptet är skrivet för (gissa 4 om det inte anges).' },
      ingredients: {
        type: 'array',
        items: { type: 'string' },
        description: 'Varje ingrediensrad ordagrant, med mängd och enhet (t.ex. "2 dl grädde"). Har receptet delmoment med egna rubriker (t.ex. "Gurksallad", "Sås"), lägg rubriken som en egen rad som slutar med kolon ("Gurksallad:") före dess ingredienser.',
      },
      instructions: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tillagningsstegen ordagrant, ett steg per element. Delmomentens rubriker som egna element som slutar med kolon, som för ingredienserna.',
      },
    },
    required: ['found', 'ingredients', 'instructions'],
  },
} as const

const RECIPE_TEXT_SYSTEM = `Du läser av recept för en svensk matplaneringsapp. Användaren har kopierat en receptsida (ofta hela sidan, med menyer, reklam och kommentarer) och klistrat in texten.
Hitta receptet i texten: titel, antal portioner, ingredienser och tillagningssteg. Skriv av texten ordagrant – översätt eller ändra inget – och hoppa över allt som inte hör till receptet (menyer, knappar, betyg, näringsvärden, kommentarer, andra recept).
Om texten inte innehåller något recept, sätt found=false och lämna tomma listor.`

/** The recipe in text the user pasted (copied from a page the app may not fetch itself). */
export async function extractRecipeFromTextWithAi(text: string, settings: AppSettings): Promise<AiRecipeExtraction> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) {
    throw new Error('Kunde inte hitta ingredienserna i texten. Klistra in från rubriken "Ingredienser" och nedåt, eller lägg till en Anthropic API-nyckel under Inställningar så kan AI läsa av texten.')
  }
  const r = await callTool<Partial<AiRecipeExtraction> & { found?: boolean }>({
    feature: 'recipe',
    apiKey,
    model: MODEL_IDS[settings.aiModel ?? 'haiku'],
    maxTokens: 8192,
    system: RECIPE_TEXT_SYSTEM,
    tool: RECIPE_TEXT_TOOL,
    content: `Inklistrad text:\n${text.slice(0, 60_000)}`,
    items: 1,
  })
  if (!r) throw new Error('AI returnerade inget giltigt svar.')
  const strList = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim()) : []
  const ingredients = strList(r.ingredients)
  if (r.found === false || ingredients.length === 0) throw new Error('Hittade inget recept i texten.')
  return {
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : undefined,
    servings: typeof r.servings === 'number' && r.servings > 0 ? Math.round(r.servings) : undefined,
    ingredients,
    instructions: strList(r.instructions),
  }
}

// ════════════════════════════════════════════════════════════════════════
// Store product matching (Mathem)
// ════════════════════════════════════════════════════════════════════════

export interface ProductMatchInput {
  itemId: string
  name: string
  amount: string
  unit: string
  /** What the recipe or the household actually wrote, when it says more than the name. */
  details?: string[]
  /** Product the household picked last time, if any. */
  current?: number
  /** The user added the row or said "Köp": never skip it as something you have at home. */
  wanted?: boolean
  candidates: Array<{ id: number; name: string; packSize: string; price: number; onSale: boolean; offer?: string; tags: string[] }>
}

export interface ProductMatch {
  itemId: string
  /** null = don't buy (basic pantry item, not a product, or no fitting candidate). */
  productId: number | null
  quantity: number
  /** An extrapris candidate that would be an acceptable swap (the user confirms it). */
  saleAlternativeId: number | null
  reason?: string
  /** Model that answered (set by matchProductsWithAi, not by the AI). */
  model?: string
}

const MATCH_TOOL = {
  name: 'submit_matches',
  description: 'Lämna in vald produkt och antal förpackningar för varje vara.',
  input_schema: {
    type: 'object',
    properties: {
      matches: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            itemId: { type: 'string' },
            productId: {
              type: ['integer', 'null'],
              description: 'id för vald kandidat, eller null om varan inte ska köpas.',
            },
            quantity: { type: 'integer', minimum: 0, description: 'Antal förpackningar.' },
            saleAlternativeId: {
              type: ['integer', 'null'],
              description: 'id för en kandidat på extrapris som är ett godtagbart byte mot productId, annars null.',
            },
            reason: { type: 'string', description: 'Kort motivering när productId är null, när du bytt bort current, eller för ett extraprisbyte.' },
          },
          required: ['itemId', 'productId', 'quantity', 'saleAlternativeId'],
        },
      },
    },
    required: ['matches'],
  },
} as const

function rulesText(settings: AppSettings): string {
  const r = settings.shoppingRules
  const lines: string[] = []
  if (r?.lactoseFree) lines.push('- Allt ska vara laktosfritt när en laktosfri variant finns bland kandidaterna (mejeri: mjölk, grädde, crème fraiche, smör, ost, yoghurt m.m.).')
  if (r?.preferSwedish) lines.push('- Välj svenskt ursprung (t.ex. "Sverige", "Svensk", taggen "Från Sverige") när det finns ett rimligt svenskt alternativ. Undantag: varor som i praktiken inte finns svenska eller där det svenska är orimligt dyrt.')
  if (r?.organicFor?.trim()) lines.push(`- Välj alltid ekologiskt (EKO/KRAV) för: ${r.organicFor.trim()}. Om ingen ekologisk kandidat finns, välj bästa andra och säg det i reason.`)
  if (settings.productRules?.trim()) lines.push(...settings.productRules.trim().split('\n').map(l => `- ${l.replace(/^[-*•]\s*/, '')}`))
  return lines.join('\n')
}

const MATCH_SYSTEM = `Du hjälper ett svenskt hushåll att handla mat online (Mathem eller ICA). För varje vara på inköpslistan får du mängd, enhet och produktkandidater från butikens sök (id, namn, förpackningsstorlek, pris, om den är på extrapris, och butikens etiketter som "Lactose free", "Från Sverige", "Ekologisk", samt eventuellt erbjudande som "3 för 56 kr").

Välj den kandidat som bäst motsvarar varan och räkna ut hur många förpackningar som behövs för att täcka mängden (minst 1). Tänk på:
- Namnet är varan i sin enklaste form. Har varan "details" är det vad receptet eller hushållet skrev. Följ det som säger vilken produkt det ska vara (märke, ekologisk, laktosfri, fetthalt, storlek), men inte tillagning som "hackad" eller "rumsvarm".
- Välj rätt sorts produkt, inte bara det som rankas högst (t.ex. "gul lök" ska vara lök, inte läsk; "fryst majs" ska vara fryst).
- Föredra vanliga basprodukter i lagom förpackning.
- Mängder som "0 st" eller små mängder kryddor (msk, tsk, krm) betyder en förpackning.
- Antal styck (t.ex. "4.8 st" lök) räknas om till lämplig förpackning (en 1 kg-påse gul lök räcker till ca 7 lökar).
- Om varan har "current" (hushållets tidigare val) ska du behålla det som productId, utom när det bryter mot en huvudregel nedan. Då väljer du en kandidat som följer regeln och förklarar kort i reason.
- Huvudreglerna nedan går före pris och sökrankning.

Sätt productId till null (och quantity 0) om varan är salt, peppar, vatten, matolja, vetemjöl eller liknande basvara som nästan alla har hemma, om raden inte är en vara, eller om ingen kandidat passar. Skriv då en kort reason.

Om varan har "wanted": true har hushållet själv lagt till den eller sagt att den ska köpas. Välj då alltid en produkt när någon kandidat passar, även för basvaror, och skriv aldrig att den nog finns hemma.`

const OFFERS_TEXT = `

Extrapriser: om productId inte är på extrapris men en annan kandidat är det, och den är ett godtagbart byte (samma sorts vara, följer huvudreglerna, rimlig förpackningsstorlek), sätt saleAlternativeId till den kandidaten och förklara kort i reason. Användaren får själv godkänna bytet. Annars null.`

/**
 * Bump when MATCH_SYSTEM or the match input changes in a way that should
 * make the store jobs ask again instead of reusing saved AI choices.
 */
const MATCH_PROMPT_VERSION = 1

/**
 * What a saved AI product choice depends on: prompt version, the product-matching
 * model setting and the household rules the AI was given. A choice is reused
 * only while this is unchanged. With "Automatiskt" every tried model's choices
 * are reused, whichever model made them.
 */
export function matchRulesSignature(settings: AppSettings): string {
  return `v${MATCH_PROMPT_VERSION}:${settings.matchModel ?? 'auto'}:${hashInputs(rulesText(settings))}`
}

/** The model for one product-matching call: the setting, or with "Automatiskt" the model test's pick. */
function matchModel(settings: AppSettings): string {
  const chosen = settings.matchModel ?? 'auto'
  return chosen === 'auto' ? pickModel(modelRecord()) : chosen
}

/** One AI call per chunk of items; returns a match for every input item it answered. */
export async function matchProductsWithAi(
  items: ProductMatchInput[],
  settings: AppSettings,
  store: ShopId,
): Promise<ProductMatch[]> {
  const apiKey = settings.anthropicApiKey?.trim()
  if (!apiKey) throw new Error('Ingen API-nyckel angiven. Lägg till den under Inställningar.')
  if (items.length === 0) return []

  const rules = rulesText(settings)
  const system = MATCH_SYSTEM
    + (rules ? `\n\nHushållets huvudregler:\n${rules}` : '')
    + (settings.shoppingRules?.preferOffers ? OFFERS_TEXT : '\n\nSätt alltid saleAlternativeId till null.')

  const model = matchModel(settings)
  const input = await callTool<{ matches?: ProductMatch[] }>({
    feature: 'match',
    store,
    apiKey,
    model,
    maxTokens: 8192,
    system,
    tool: MATCH_TOOL,
    content: `Inköpslista med kandidater:\n${JSON.stringify(items)}`,
    items: items.length,
  })
  const raw = input?.matches ?? []

  const byId = new Map(items.map(i => [i.itemId, i]))
  return raw.flatMap(m => {
    const input = byId.get(m.itemId)
    if (!input) return []
    const isCandidate = (id: number | null | undefined) => id != null && input.candidates.some(c => c.id === id)
    const valid = isCandidate(m.productId)
    const alt = settings.shoppingRules?.preferOffers && isCandidate(m.saleAlternativeId)
      && m.saleAlternativeId !== m.productId
      && input.candidates.find(c => c.id === m.saleAlternativeId)?.onSale
      ? m.saleAlternativeId : null
    return [{
      itemId: m.itemId,
      productId: valid ? m.productId : null,
      quantity: valid ? Math.max(1, Math.round(m.quantity) || 1) : 0,
      saleAlternativeId: valid ? alt : null,
      // The AI sometimes cites candidate numbers ("(id 1)", "kandidat 2"), which mean nothing to the user.
      reason: m.reason?.replace(/\s*\((?:id|kandidat)\s*\d+(?:\s*,[^)]*)?\)/gi, '').replace(/\s+/g, ' ').trim(),
      model,
    }]
  })
}
