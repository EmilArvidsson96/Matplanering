import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Link2, Loader2, Search } from 'lucide-react'
import SubPage, { type SubPageHandle } from '../common/SubPage'
import DishImage from '../common/DishImage'
import RecipePasteBox from '../library/RecipePasteBox'
import { useLibraryStore } from '../../store/libraryStore'
import { useSettingsStore } from '../../store/settingsStore'
import { record, notify } from '../../store/undoStore'
import { splitRecipeIntoParts, type AiRecipePart } from '../../api/anthropic'
import { fetchRecipeFromUrl, RecipeBlockedError, type RecipeFetchResult } from '../../utils/recipeFetcher'
import { partKey, partSource, partsOf, replacePart, type PartSource } from '../../utils/recipeParts'
import type { Dish } from '../../types'

/** Change a recipe with an undo step (the library has no undo of its own). */
function updateWithUndo(dishId: string, patch: Partial<Dish>, label: string) {
  const { dishes, updateDish } = useLibraryStore.getState()
  const before = dishes.find(d => d.id === dishId)
  if (!before) return
  const undoPatch = Object.fromEntries(Object.keys(patch).map(k => [k, before[k as keyof Dish]])) as Partial<Dish>
  updateDish(dishId, patch)
  record(() => updateDish(dishId, undoPatch), () => updateDish(dishId, patch))
  notify(label)
}

// ---------------------------------------------------------------------------
// Split into parts (AI), with a preview before anything changes
// ---------------------------------------------------------------------------
export function PartsTool({ dish, onClose }: { dish: Dish; onClose: () => void }) {
  const settings = useSettingsStore(s => s.settings)
  const [parts, setParts] = useState<AiRecipePart[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pageRef = useRef<SubPageHandle>(null)

  async function run() {
    setError(null); setParts(null)
    try {
      setParts(await splitRecipeIntoParts(dish, settings))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  useEffect(() => { void run() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function apply() {
    if (!parts?.length) return
    const ingPart = new Map<number, string>()
    const stepPart = new Map<number, string>()
    for (const p of parts) {
      for (const i of p.ingredients) if (!ingPart.has(i)) ingPart.set(i, p.name)
      for (const i of p.steps) if (!stepPart.has(i)) stepPart.set(i, p.name)
    }
    updateWithUndo(dish.id, {
      ingredients: dish.ingredients.map((ing, i) => ({ ...ing, part: ingPart.get(i) })),
      instructions: (dish.instructions ?? []).map((s, i) => ({ ...s, part: stepPart.get(i) })),
    }, `${dish.name} är uppdelad i ${parts.length} delmoment`)
    pageRef.current ? pageRef.current.close() : onClose()
  }

  const leftover = parts ? dish.ingredients.filter((_, i) => !parts.some(p => p.ingredients.includes(i))) : []

  return (
    <SubPage ref={pageRef} title="Dela upp i delmoment" subtitle={dish.name} onClose={onClose}
      footer={parts && parts.length > 0 ? (
        <button onClick={apply} className="btn-primary w-full h-12 inline-flex items-center justify-center gap-2">
          <Check className="w-4 h-4" /> Använd delmomenten
        </button>
      ) : undefined}
    >
      <div className="space-y-3">
        {!parts && !error && (
          <div className="card flex items-center gap-2 text-sm text-ink-muted py-8 justify-center">
            <Loader2 className="w-4 h-4 animate-spin" /> Delar upp receptet…
          </div>
        )}
        {error && (
          <div className="card p-4 space-y-3">
            <p className="text-sm text-red-700">{error}</p>
            <button onClick={run} className="h-10 px-4 rounded-full bg-canvas text-sm font-medium">Försök igen</button>
          </div>
        )}
        {parts && parts.length === 0 && (
          <p className="card p-4 text-sm text-ink-muted">Receptet verkar inte bestå av separata delar. Du kan ange delmoment för hand under Redigera → Ingredienser.</p>
        )}
        {parts && parts.length > 0 && (
          <>
            <p className="text-sm text-ink-muted px-1">
              Delmomenten går att söka efter och byta ut, t.ex. mot en gurksallad från ett annat recept. Inköpslistan påverkas inte.
            </p>
            {parts.map(p => (
              <section key={p.name} className="card p-4">
                <h3 className="text-[15px] font-semibold">{p.name}</h3>
                <p className="text-[13px] text-ink-muted mt-1">
                  {p.ingredients.map(i => dish.ingredients[i]?.name).filter(Boolean).join(', ')}
                </p>
                {p.steps.length > 0 && <p className="text-xs text-ink-faint mt-1">{p.steps.length} steg</p>}
              </section>
            ))}
            {leftover.length > 0 && (
              <p className="text-xs text-ink-muted px-1">Utan delmoment: {leftover.map(i => i.name).join(', ')}</p>
            )}
          </>
        )}
      </div>
    </SubPage>
  )
}

// ---------------------------------------------------------------------------
// Swap one part for another recipe's (or a new recipe)
// ---------------------------------------------------------------------------
type Candidate = { key: string; dish: Dish; part?: string; source: PartSource }

export function SwapPart({ dish, part, onClose }: { dish: Dish; part: string; onClose: () => void }) {
  const dishes = useLibraryStore(s => s.dishes)
  const [query, setQuery] = useState(part)
  const [url, setUrl] = useState('')
  const [fetched, setFetched] = useState<RecipeFetchResult | null>(null)
  const [fetchState, setFetchState] = useState<{ loading: boolean; error?: string; blocked?: string }>({ loading: false })
  const [pasteOpen, setPasteOpen] = useState(false)
  const pageRef = useRef<SubPageHandle>(null)

  const candidates = useMemo<Candidate[]>(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: Candidate[] = []
    for (const d of dishes) {
      for (const p of partsOf(d)) {
        if (d.id === dish.id && partKey(p) === partKey(part)) continue
        if (p.toLowerCase().includes(q)) out.push({ key: `${d.id}|${p}`, dish: d, part: p, source: partSource(d, p) })
      }
      if (d.id !== dish.id && d.name.toLowerCase().includes(q) && d.ingredients.length > 0) {
        out.push({ key: d.id, dish: d, source: partSource(d) })
      }
    }
    return out.slice(0, 30)
  }, [dishes, query, dish.id, part])

  function swap(source: PartSource) {
    updateWithUndo(dish.id, replacePart(dish, part, source), `${part} bytt mot ${source.name}`)
    pageRef.current ? pageRef.current.close() : onClose()
  }

  async function fetchUrl() {
    setFetchState({ loading: true })
    setFetched(null)
    try {
      setFetched(await fetchRecipeFromUrl(url.trim()))
      setFetchState({ loading: false })
    } catch (e) {
      if (e instanceof RecipeBlockedError) { setFetchState({ loading: false, blocked: e.message }); setPasteOpen(true); return }
      setFetchState({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  }

  /** A new recipe: its parts to choose from, or the whole recipe. */
  const newOptions: PartSource[] = fetched
    ? (() => {
        const whole = { name: fetched.title?.trim() || part, ingredients: fetched.ingredients, instructions: fetched.instructions ?? [] }
        const parts = partsOf(whole)
        return [
          ...parts.map(p => partSource(whole, p)),
          { ...partSource(whole), name: parts.length ? `${whole.name} (hela)` : whole.name },
        ].map(src => ({ ...src, portionsBase: fetched.portionsBase || src.portionsBase }))
      })()
    : []

  return (
    <SubPage ref={pageRef} title={`Byt ut ${part.toLowerCase()}`} subtitle={dish.name} onClose={onClose}>
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-sm text-ink-muted px-1">
            Välj en annan {part.toLowerCase()} från biblioteket – ett delmoment i ett annat recept eller ett helt recept.
            Ingredienser och steg byts ut i receptet, och inköpslistan följer med.
          </p>
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-ink-muted" />
            <input
              autoFocus
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Sök delmoment eller recept…"
              className="field pl-11 rounded-full"
            />
          </div>
          <ul className="card overflow-hidden divide-y divide-line-soft">
            {candidates.length === 0 && (
              <li className="px-4 py-5 text-sm text-ink-faint text-center">Inget i biblioteket matchar. Hämta ett nytt recept nedanför.</li>
            )}
            {candidates.map(c => (
              <li key={c.key}>
                <button onClick={() => swap(c.source)} className="w-full text-left px-4 min-h-[56px] py-2 flex items-center gap-3 hover:bg-canvas">
                  <DishImage dish={c.dish} className="w-10 h-10 rounded-lg object-cover shrink-0 bg-canvas" fallback={<span className="w-10 h-10 rounded-lg bg-canvas shrink-0" />} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium text-ink truncate">{c.part ?? c.dish.name}</span>
                    <span className="block text-xs text-ink-muted truncate">
                      {c.part ? `Delmoment i ${c.dish.name}` : 'Hela receptet'} · {c.source.ingredients.length} ingredienser
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-2">
          <h3 className="eyebrow px-1">Nytt recept</h3>
          <div className="p-1.5 pl-4 flex items-center gap-2 rounded-3xl bg-white">
            <Link2 className="w-[18px] h-[18px] text-ink-muted shrink-0" />
            <input
              type="url"
              aria-label="Receptlänk"
              value={url}
              onChange={e => { setUrl(e.target.value); setFetchState({ loading: false }) }}
              onKeyDown={e => e.key === 'Enter' && url.trim() && fetchUrl()}
              placeholder="Klistra in receptlänk"
              className="flex-1 min-w-0 h-10 bg-transparent text-base text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <button
              onClick={fetchUrl}
              disabled={!url.trim() || fetchState.loading}
              className="h-10 px-4 rounded-full bg-mint text-mint-ink font-semibold text-sm disabled:opacity-40 shrink-0"
            >
              {fetchState.loading ? 'Hämtar…' : 'Hämta'}
            </button>
          </div>
          {fetchState.error && <p className="text-sm text-red-700 px-1">{fetchState.error}</p>}
          {pasteOpen
            ? <RecipePasteBox url={url} hint={fetchState.blocked} autoFocus onParsed={r => { setFetched(r); setPasteOpen(false) }} />
            : <button onClick={() => setPasteOpen(true)} className="px-1 text-[13px] font-semibold text-brand-700 hover:underline">Eller klistra in receptet</button>}
          {newOptions.length > 0 && (
            <ul className="card overflow-hidden divide-y divide-line-soft">
              {newOptions.map(src => (
                <li key={src.name}>
                  <button onClick={() => swap(src)} className="w-full text-left px-4 min-h-[56px] py-2 flex items-center gap-3 hover:bg-canvas">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-medium text-ink truncate">Byt mot {src.name}</span>
                      <span className="block text-xs text-ink-muted truncate">
                        {src.ingredients.slice(0, 4).map(i => i.name).join(', ')}{src.ingredients.length > 4 ? ` … (${src.ingredients.length})` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SubPage>
  )
}
