export type Protein =
  | 'kyckling' | 'nöt' | 'fläsk' | 'fisk' | 'skaldjur'
  | 'lamm' | 'vilt' | 'vegetarisk' | 'vegan'

export type Carb = 'ris' | 'pasta' | 'potatis' | 'nudlar' | 'bröd' | 'ingen'

export type Cuisine =
  | 'svensk' | 'italiensk' | 'asiatisk' | 'japansk' | 'koreansk'
  | 'indisk' | 'mellanöstern' | 'mexikansk' | 'fransk' | 'nordafrikansk' | 'övrigt'

export type DishType =
  | 'soppa' | 'sallad' | 'paj' | 'gryta' | 'grillat'
  | 'bowl' | 'burgare' | 'taco' | 'wrap' | 'pizza'
  | 'pasta' | 'curry' | 'risotto' | 'omelett' | 'smörgås'
  | 'wok' | 'sushi' | 'köttbit'

export type Tag = 'snabb' | 'festlig' | 'barnvänlig' | 'lowfodmap' | 'lchf' | 'stark' | 'lågfett'

export type SortOrder = 'popularitet' | 'säsong' | 'alfabetisk'

/** Matches ICA's article groups. Labels and order live in src/data/categories.ts. */
export type ShoppingCategory =
  | 'fruktgrönt' | 'köttfågel' | 'chark' | 'fiskskaldjur' | 'ost' | 'mejeriägg' | 'brödbageri'
  | 'skafferi' | 'godissnacks' | 'dryck' | 'djupfryst' | 'hushåll' | 'övrigt'

export interface Ingredient {
  id: string
  name: string
  amount: number
  unit: string
  category: ShoppingCategory
  portionsBase: number
  /** The part of the recipe it belongs to ("Gurksallad" in "Hoisinkyckling med gurksallad"); empty = the dish itself. */
  part?: string
}

export interface TemporaryIngredient {
  id: string
  name: string
  amount: string
  unit: string
  category: ShoppingCategory
}

export interface CookingRecord {
  weekId: string   // "YYYY-MM-DD" (Saturday)
  date: string
  portions: number
}

export interface RecipeStep {
  id: string
  text: string
  /** The part of the recipe the step belongs to, as on Ingredient. */
  part?: string
}

export interface Dish {
  id: string
  name: string
  protein: Protein[]
  carb: Carb[]
  cuisine: Cuisine
  type: DishType[]
  tags: Tag[]
  recipeUrl: string
  ingredients: Ingredient[]
  instructions: RecipeStep[]
  notes: string
  cookingHistory: CookingRecord[]
  preferredMonths: number[]   // 1–12, overrides computed season; empty = use history
  /** AI results saved on the recipe so they survive reloads and other devices. */
  ai?: DishAiData
  yieldUnit?: string          // what the recipe yields, e.g. "bullar", "limpor"; empty = portioner
  /** Picture chosen by the user. Wins over `autoImage`. */
  imageUrl?: string
  /** Picture found automatically (recipe page or image search). */
  autoImage?: DishAutoImage
}

export interface DishAutoImage {
  /** Empty when nothing good was found (retried after a while). */
  url: string
  source?: 'recipe' | 'search'
  /** Page the picture comes from. */
  pageUrl?: string
  /** Other pictures that passed the checks, best first — offered in the editor. */
  alternatives?: string[]
  /** Name + link it was found for; a change triggers a new search. */
  key: string
  at: string   // ISO date
  /** Search version it was made with (missing = 1), see AUTO_IMAGE_VERSION. */
  v?: number
}

export interface RecipeImprovement {
  title: string         // short label
  detail: string        // the actual suggestion, ready to add as a note
  category: string      // e.g. "smak", "teknik", "hälsa", "tid", "tillbehör"
  /** True once the suggestion has been added to the recipe's notes. */
  applied?: boolean
}

export interface DishAiData {
  /** Last "split into clearer steps" result; `hash` is of the instructions it was made from. */
  split?: { hash: string; steps: string[]; at: string }
  /** Last improvement suggestions (kept even after the recipe changes). */
  improvements?: { items: RecipeImprovement[]; at: string }
}

export type MealType = 'lunch' | 'middag'

export interface MealComponent {
  id: string
  dishId: string | null
  name: string
  portionsMode: 'own' | 'total'
  portions: number   // only used when portionsMode === 'own'
}

export interface PlannedMeal {
  id: string
  name: string
  components: MealComponent[]
  isRemainder: boolean
  notes: string
  usesIngredientsFromHome: string
  temporaryIngredients: TemporaryIngredient[]
  /** Extra portions cooked on top of what's eaten, to put in the freezer. */
  freezePortions?: number
  /** 'extra' = cooked/baked for later (freezer, baking) — not eaten from this week's portions. */
  kind?: 'meal' | 'extra'
  extraType?: ExtraType
  /** Day the extra cooking/baking is planned for ("YYYY-MM-DD"), optional. */
  plannedDate?: string
  /** Taken off the shopping list on the Inköp page: its ingredients aren't bought this week. */
  skipShopping?: boolean
}

export type ExtraType = 'frys' | 'bak'

export interface MealAssignment {
  mealId: string
  portions: number   // portions cooked at this specific slot
}

export interface ScheduleSlot {
  date: string       // "YYYY-MM-DD"
  type: MealType
  assignments: MealAssignment[]   // replaces old assignedMealIds
  portionsNeeded: number
  event: string
}

export interface ShoppingItem {
  id: string
  name: string
  amount: string
  unit: string
  category: ShoppingCategory
  isAutoAdded: boolean
  /**
   * The texts this row was made from when they say more than the name
   * ("färsk hackad koriander", "Arla eko mellanmjölk 1,5 %"). The name is the
   * simple form the stores are searched for; these keep the details.
   */
  details?: string[]
  /** Also wanted by hand: the row stays when no recipe needs it any more. */
  manual?: boolean
  dishIds: string[]   // dishes this item came from (multiple if merged)
  /** Recipe ingredients this row is made of, kept in step with the week's meals. */
  sources?: ShoppingSource[]
  isPurchased: boolean
  isExcluded: boolean
  /** Why it's excluded: marked at home this week, always at home, or in stock. */
  excludedReason?: 'home' | 'pantry' | 'stock'
  excludedAt?: string
  /** Soft delete: shown under Borttagna until the list is rebuilt. */
  deletedAt?: string
  /** Answered "Köp" to "Har du redan hemma?". */
  homeAnswer?: 'buy'
  /** Suggested Mathem product (fetched in the background, saved with the week). */
  mathem?: MathemSuggestion
  /** Suggested ICA Handla product in the chosen ICA store (same idea as mathem). */
  ica?: IcaSuggestion
  /** Suggested Willys product (same idea as mathem; Willys prices are the same in every store online). */
  willys?: WillysSuggestion
}

/** One recipe ingredient behind a shopping row, scaled to the meal's portions. */
export interface ShoppingSource {
  mealId: string
  dishId: string
  name: string     // as written in the recipe
  amount: number
  unit: string
}

/** What we keep about an ICA Handla or Willys product on a shopping row (price = last seen). */
export interface IcaSnapshot {
  /** ICA: product UUID. Willys: product code, e.g. "101895177_ST" (both used by the cart). */
  productId: string
  name: string
  packSize: string
  imageUrl?: string
  price: number
  onSale: boolean
  /** e.g. "3 för 56 kr". */
  offer?: string
  url?: string
}

/** One more product bought for the same row, e.g. a second flavour. */
export interface ExtraProduct<P> {
  product: P
  quantity: number
}

export interface IcaSuggestion extends Omit<MathemSuggestion, 'product' | 'saleAlt' | 'saleReason' | 'extras'> {
  product: IcaSnapshot | null
  extras?: ExtraProduct<IcaSnapshot>[]
  /** ICA store number the price is from. */
  store: string
}

export type WillysSnapshot = IcaSnapshot

export interface WillysSuggestion extends Omit<MathemSuggestion, 'product' | 'saleAlt' | 'saleReason' | 'extras'> {
  product: WillysSnapshot | null
  extras?: ExtraProduct<WillysSnapshot>[]
}

/** What we keep about a Mathem product on a shopping row (price = last seen). */
export interface MathemSnapshot {
  productId: number
  name: string
  packSize: string
  imageUrl?: string
  price: number
  onSale: boolean
}

export interface MathemSuggestion {
  product: MathemSnapshot | null
  quantity: number
  /** Put in the cart. False = skip (not a product, not found, or the user said no). */
  include: boolean
  /** More products for the same row (several kinds of the same thing), each with its own quantity. */
  extras?: ExtraProduct<MathemSnapshot>[]
  /** manual = the user picked it; match = matched to the product chosen in another store. */
  source?: 'preference' | 'ai' | 'search' | 'manual' | 'match'
  /** Search query whose (locally cached) hits are the alternatives. */
  query: string
  note?: string
  /** Extrapris swap the user hasn't answered yet. */
  saleAlt?: MathemSnapshot
  saleReason?: string
  matchedAt: string
  /** The AI decision behind a source 'ai' row, so the app can see whether it was kept. */
  ai?: AiDecision
}

/** One AI product decision (new or reused from ai-memory.json). */
export interface AiDecision {
  id: string
  /** Model that made it (claude-haiku-4-5 or claude-haiku-5-5 while they are tested against each other). */
  model: string
  /** Product the AI picked, or null when it said to skip the row. */
  productId: number | string | null
  /** Extrapris alternative it offered (Mathem). */
  altId?: number
}

/** Whether the household kept an AI decision when it sent the basket to the store. */
export interface AiOutcome {
  model: string
  store: ShopId
  ok: boolean
  at: string               // ISO time
}

export interface UnitConversion {
  id: string
  fromUnit: string
  ingredientHint?: string  // if set, only applies when ingredient name contains this
  toGrams: number
}

export interface StepsCompleted {
  portioner?: boolean
  brainstorm?: boolean
  schema?: boolean
}

export interface WeekPlan {
  id: string              // Saturday "YYYY-MM-DD" — stable nav identifier
  startDate: string       // actual first day (may differ from id)
  startMealType: MealType // first meal of the window
  endDate: string         // actual last day
  endMealType: MealType   // last meal of the window
  householdSize: number
  meals: PlannedMeal[]
  schedule: ScheduleSlot[]
  shoppingList: ShoppingItem[]
  stepsCompleted?: StepsCompleted
  actualCost?: number | null
  dismissedMergePairs?: string[]  // normalized keys for dismissed similar-ingredient suggestions
}

export type AiModel = 'haiku' | 'sonnet' | 'opus'

export interface AppSettings {
  defaultHouseholdSize: number
  costPerPortion: number
  pantryItems: string[]
  unitConversions: UnitConversion[]
  anthropicApiKey?: string
  aiModel?: AiModel
  /** Model for picking store products: 'auto' (default) tries several and favours the cheapest that does well (utils/modelTest.ts), or a model id. */
  matchModel?: string
  calibrationModel?: AiModel
  costOverrides?: Record<string, number>  // lexicon canonical name → calibrated SEK/kg
  recipeSiteRules?: Record<string, RecipeSiteRule>  // hostname (no www.) → learned scraping rule
  /** Learned ingredient → store product choices, keyed by normalized ingredient name. */
  productPreferences?: Record<string, ProductPreference>
  /** Same as productPreferences, for ICA Handla. */
  icaProductPreferences?: Record<string, ProductPreference>
  /** Same as productPreferences, for Willys. */
  willysProductPreferences?: Record<string, ProductPreference>
  /** Main rules for picking store products. */
  shoppingRules?: ShoppingRules
  /** Extra free-text household rules for picking products. */
  productRules?: string
  /** Categories the household set by hand, keyed by categoryKey(name). Win over ICA's table. */
  categoryOverrides?: Record<string, ShoppingCategory>
  /** ICA store used for ICA Handla (account number from the store's ica.se address). */
  icaStore?: { id: string; name: string }
  /** Store the "Fyll korg" button uses by default (last one used). */
  preferredShop?: ShopId
  /** Delivery, picking and other fees per store, set by the household (defaults are estimates). */
  storeFees?: Partial<Record<ShopId, StoreFees>>
  /** Compare stores with fees included. */
  compareWithFees?: boolean
  /** Things bought in a big pack and only when they run out, by ingredient key. */
  stockItems?: Record<string, StockItem>
  /** Ingredient keys where the user said no to "Gör till förrådsvara?". */
  stockDeclined?: string[]
  /** Products never to suggest again, per ingredient key. */
  productAvoid?: Record<string, number[]>
  /** How often each ingredient was at home vs bought when asked. */
  homeStats?: Record<string, { home: number; buy: number }>
}

/** A förrådsvara: bought in a big pack, only when it runs out. */
export interface StockItem {
  name: string
  category?: ShoppingCategory
  productId?: number
  productName?: string
  packSize?: string
  imageUrl?: string
  /** Estimate baseline: fraction left at the start of this week (1 = new pack). */
  baseline: { weekId: string; fraction: number }
  /** Share of the pack used by planned recipes per week (-1 = couldn't measure). */
  usage: Record<string, number>
  /** Set by hand: 'out' puts it on the list; 'low' asks. */
  manual?: 'low' | 'out'
  /** Don't ask "Har du kvar?", the user says when it's out. */
  neverAsk?: boolean
}

export type ShopId = 'mathem' | 'ica' | 'willys'

/** What a store charges on top of the products, in kr per order. */
export interface StoreFees {
  delivery: number
  /** Plockavgift. */
  picking: number
  /** Other service fees (bag fee, small-order fee …). */
  other: number
  /** Free delivery from this cart total (kr), if the store has that. */
  freeDeliveryOver?: number
}

export interface ShoppingRules {
  lactoseFree: boolean     // always lactose-free where a lactose-free variant exists
  preferSwedish: boolean   // Swedish origin unless there's no reasonable Swedish option
  preferOffers: boolean    // suggest swaps to extrapris products (the user confirms each swap)
  organicFor: string       // product types that should always be organic, e.g. "spannmål, pasta, mjöl"
}

/** A store product the household has chosen for an ingredient before. */
export interface ProductPreference {
  store: ShopId
  /** Mathem: numeric product id. ICA: product UUID. Willys: product code. */
  productId: number | string
  name: string        // product full name when chosen
  packSize: string    // e.g. "5 dl", "Sverige, 900 g"
  chosenAt: string    // ISO date of the latest choice
  timesChosen: number
  /** Always buy this many packs, whatever recipes need. */
  fixedQuantity?: number
}

/** CSS selectors learned (via AI) for scraping recipes from a site without AI next time. */
export interface RecipeSiteRule {
  ingredientSelector: string
  instructionSelector?: string
  titleSelector?: string
  servingsSelector?: string
  learnedAt: string   // ISO date
}

export interface LibraryData {
  dishes: Dish[]
}

/** The app's AI features, as logged in ai-usage/YYYY-MM.json. */
export type AiFeature = 'match' | 'cleanup' | 'calibrate' | 'split' | 'improve' | 'recipe' | 'parts'

/**
 * One AI event: a call to the Anthropic API, or (saved: true) work answered
 * from earlier AI results instead of a new call. Saved per month in the data repo.
 */
export interface AiUsageRecord {
  id: string
  at: string               // ISO timestamp
  feature: AiFeature
  /** Store, for product matching. */
  store?: ShopId
  /** Exact model id. Not set when saved is true. */
  model?: string
  /** Token counts from the API response. */
  input?: number
  output?: number
  cacheWrite?: number
  cacheRead?: number
  /** Rows, items or images the event covered. */
  items?: number
  /** Answered from saved AI results, no API call. `items` says how many. */
  saved?: boolean
  /** Why the call failed. */
  error?: string
  /** How long the call took, in ms. */
  ms?: number
  /** Set when the response stopped for another reason than the expected tool call. */
  stopReason?: string
}

/**
 * The AI's product choice for an ingredient in one store, kept so the next
 * shopping list can reuse it instead of asking again. Saved in ai-memory.json.
 */
export interface AiProductMemory {
  /** Chosen product, or null when the AI said not to buy it. */
  productId: number | string | null
  name?: string
  packSize?: string
  /** Packs the AI chose, for the amount and unit below. */
  quantity: number
  amount: string
  unit: string
  reason?: string
  /** Candidate ids the AI saw. Kept when it skipped the row or chose a product that breaks a rule. */
  seen?: Array<number | string>
  /** Decision id and model, carried onto rows that reuse it (see AiDecision). */
  id?: string
  model?: string
  /** Signature of the prompt, model and household rules the choice was made under. */
  rules: string
  at: string               // ISO time
}
