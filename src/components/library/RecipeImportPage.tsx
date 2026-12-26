import { useMemo, useRef, useState } from 'react'
import { Check, FileUp } from 'lucide-react'
import SubPage, { type SubPageHandle } from '../common/SubPage'
import { useLibraryStore } from '../../store/libraryStore'
import { useSettingsStore } from '../../store/settingsStore'
import { notify } from '../../store/undoStore'
import {
  importChanges, nameKey, planImport, readRecipes, resolveImport, variantName,
  type ImportChoice, type ImportItem,
} from '../../utils/recipeTransfer'

const CHOICES: { id: ImportChoice; label: string }[] = [
  { id: 'replace', label: 'Skriv över' },
  { id: 'merge', label: 'Slå ihop' },
  { id: 'variant', label: 'Ny variant' },
  { id: 'skip', label: 'Hoppa över' },
]

/**
 * Read recipes from files or pasted text. New ones are ticked from the start;
 * for each one that is already in the library the user says what to do, and
 * nothing is imported until all are answered.
 */
export default function RecipeImportPage({ onClose }: { onClose: () => void }) {
  const page = useRef<SubPageHandle>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [items, setItems] = useState<ImportItem[] | null>(null)
  const [choices, setChoices] = useState<Record<string, ImportChoice>>({})
  const [names, setNames] = useState<Record<string, string>>({})

  const dishes = useLibraryStore(s => s.dishes)
  const libraryNames = useMemo(() => new Set(dishes.map(d => nameKey(d.name))), [dishes])

  function read(sources: { name?: string; text: string }[]) {
    try {
      const overrides = useSettingsStore.getState().settings.categoryOverrides
      const recipes = sources.flatMap(({ name, text }) => {
        try {
          return readRecipes(text, overrides)
        } catch (e) {
          throw new Error(`${name ? `${name}: ` : ''}${e instanceof Error ? e.message : e}`)
        }
      })
      const plan = planImport(recipes, useLibraryStore.getState().dishes)
      // Suggested names for variants: free in the library, the file and among each other.
      const taken = new Set([...libraryNames, ...plan.filter(i => i.status === 'new').map(i => nameKey(i.recipe.name))])
      const suggested: Record<string, string> = {}
      for (const i of plan) {
        if (i.status !== 'conflict' && i.status !== 'duplicate') continue
        const own = i.recipe.name || i.existing?.name || ''
        // Same id but renamed in the file: that name is already its own.
        suggested[i.key] = taken.has(nameKey(own)) ? variantName(own, taken) : own
        taken.add(nameKey(suggested[i.key]))
      }
      setItems(plan)
      setNames(suggested)
      setChoices({})
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function readFiles(files: FileList | null) {
    if (!files?.length) return
    read(await Promise.all([...files].map(async f => ({ name: files.length > 1 ? f.name : undefined, text: await f.text() }))))
  }

  const of = (...status: ImportItem['status'][]) => (items ?? []).filter(i => status.includes(i.status))
  const asked = of('conflict', 'duplicate')
  const conflicts = of('conflict')
  const fresh = of('new')
  const same = of('same')
  const invalid = of('invalid')

  // New recipes come in unless unticked; the others need an answer.
  const choiceOf = (i: ImportItem): ImportChoice | undefined => choices[i.key] ?? (i.status === 'new' ? 'replace' : undefined)
  const decided = [...asked, ...fresh].flatMap(item => {
    const choice = choiceOf(item)
    return choice ? [{ item, choice, name: names[item.key] }] : []
  })
  const unanswered = asked.filter(i => !choices[i.key]).length
  const active = decided.filter(d => d.choice !== 'skip')
  /** Names the import would give to several recipes, or that are taken. */
  const variantNames = active.filter(d => d.choice === 'variant').map(d => nameKey(d.name ?? ''))
  const freshNames = new Set(active.filter(d => d.item.status === 'new').map(d => nameKey(d.item.recipe.name)))
  function nameProblem(key: string): string | null {
    const n = nameKey(names[key] ?? '')
    if (!n) return 'Varianten behöver ett namn.'
    if (libraryNames.has(n) || freshNames.has(n) || variantNames.filter(v => v === n).length > 1) return 'Det finns redan ett recept med det namnet.'
    return null
  }
  const badNames = active.some(d => d.choice === 'variant' && nameProblem(d.item.key))

  const choose = (key: string, choice: ImportChoice) => setChoices(c => ({ ...c, [key]: choice }))

  function run() {
    const library = useLibraryStore.getState()
    const { added, updated } = resolveImport(decided, library.dishes)
    library.importDishes(added, updated)
    const label = [added.length && `${added.length} ${added.length === 1 ? 'nytt' : 'nya'}`, updated.length && `${updated.length} ${updated.length === 1 ? 'uppdaterat' : 'uppdaterade'}`]
      .filter(Boolean).join(', ')
    page.current?.close(() => notify(`Recept importerade: ${label}`))
  }

  const footer = items && (
    <div className="flex gap-2.5">
      <button onClick={() => setItems(null)} className="btn-secondary flex-1">Börja om</button>
      <button
        onClick={run}
        disabled={unanswered > 0 || active.length === 0 || badNames}
        className="btn-primary flex-[2] disabled:opacity-40"
      >
        {unanswered > 0 ? `${unanswered} kvar att välja` : active.length === 0 ? 'Inget att importera' : `Importera ${active.length} recept`}
      </button>
    </div>
  )

  return (
    <SubPage ref={page} title="Importera recept" onClose={onClose} footer={footer}>
      {!items ? (
        <div className="space-y-4">
          <input
            ref={fileInput} type="file" multiple accept="application/json,.json,.txt,.md" className="hidden"
            onChange={e => { void readFiles(e.target.files); e.target.value = '' }}
          />
          <button
            onClick={() => fileInput.current?.click()}
            onDragOver={e => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); void readFiles(e.dataTransfer.files) }}
            className={`w-full rounded-3xl border-[1.5px] border-dashed px-4 py-8 flex flex-col items-center gap-2 text-center ${dragging ? 'border-brand-600 bg-mint' : 'border-ink-faint/60 hover:bg-white'}`}
          >
            <FileUp className="w-6 h-6 text-ink-muted" />
            <span className="text-[15px] font-semibold text-ink">Välj fil</span>
            <span className="text-[13px] text-ink-muted">JSON med ett eller flera recept</span>
          </button>
          <div>
            <label htmlFor="import-text" className="field-label">Eller klistra in</label>
            <textarea
              id="import-text"
              rows={7}
              value={pasted}
              onChange={e => { setPasted(e.target.value); setError('') }}
              placeholder="Klistra in svaret från Claude. Text runt om gör inget."
              className="w-full rounded-3xl bg-white px-4 py-3 text-base text-ink placeholder:text-ink-faint resize-y focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
            <button onClick={() => read([{ text: pasted }])} disabled={!pasted.trim()} className="mt-2 h-11 px-5 rounded-full bg-mint text-mint-ink font-semibold text-sm disabled:opacity-40">
              Läs in
            </button>
          </div>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <p className="text-[13px] text-ink-muted px-1">Inget ändras förrän du har sett vad som läses in.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {asked.length > 0 && (
            <section aria-label="Finns redan" className="space-y-2.5">
              <h3 className="text-[15px] font-semibold px-1">Finns redan ({asked.length})</h3>
              {conflicts.length > 1 && (
                <div className="px-1">
                  <p className="text-[13px] text-ink-muted mb-1.5">Välj för alla</p>
                  <div className="grid grid-cols-2 sm:flex gap-2">
                    {CHOICES.map(c => {
                      const on = conflicts.every(i => choices[i.key] === c.id)
                      return (
                        <button key={c.id} aria-pressed={on} className={`chip justify-center ${on ? 'chip-on' : 'chip-off'}`}
                          onClick={() => setChoices(prev => ({ ...prev, ...Object.fromEntries(conflicts.map(i => [i.key, c.id])) }))}>
                          {c.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
              {asked.map(item => (
                <ConflictCard
                  key={item.key}
                  item={item}
                  choice={choices[item.key]}
                  onChoose={c => choose(item.key, c)}
                  name={names[item.key] ?? ''}
                  onName={n => setNames(prev => ({ ...prev, [item.key]: n }))}
                  nameProblem={choices[item.key] === 'variant' ? nameProblem(item.key) : null}
                  nameTaken={!!item.existing && !!item.recipe.name && nameKey(item.recipe.name) !== nameKey(item.existing.name) && libraryNames.has(nameKey(item.recipe.name))}
                />
              ))}
            </section>
          )}

          {fresh.length > 0 && (
            <section aria-label="Nya recept" className="space-y-2.5">
              <h3 className="text-[15px] font-semibold px-1">Nya ({fresh.length})</h3>
              <ul className="card overflow-hidden divide-y divide-line-soft">
                {fresh.map(item => {
                  const on = choiceOf(item) !== 'skip'
                  const { ingredients, instructions } = item.recipe.content
                  return (
                    <li key={item.key}>
                      <button role="checkbox" aria-checked={on} onClick={() => choose(item.key, on ? 'skip' : 'replace')} className="w-full px-4 py-3 flex items-start gap-3 text-left hover:bg-canvas/60">
                        <span className={`w-5 h-5 mt-0.5 rounded-md shrink-0 flex items-center justify-center ${on ? 'bg-brand-600 text-white' : 'border-2 border-ink-faint'}`}>
                          {on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px] font-semibold text-ink">{item.recipe.name}</span>
                          <span className="block text-[13px] text-ink-muted">{ingredients?.length ?? 0} {ingredients?.length === 1 ? 'ingrediens' : 'ingredienser'} · {instructions?.length ?? 0} steg</span>
                          <Remarks item={item} />
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {(same.length > 0 || invalid.length > 0) && (
            <div className="px-1 space-y-1 text-[13px] text-ink-muted">
              {same.length > 0 && <p>{same.length} recept är likadana som i biblioteket och hoppas över.</p>}
              {invalid.length > 0 && <p>{invalid.length} recept saknar namn och kan inte importeras.</p>}
            </div>
          )}
        </div>
      )}
    </SubPage>
  )
}

/** What the file's author wrote about the recipe, and what couldn't be read. */
function Remarks({ item }: { item: ImportItem }) {
  const { comment, warnings } = item.recipe
  return (
    <>
      {comment && <span className="block mt-1 text-sm text-ink-soft">”{comment}”</span>}
      {warnings.map(w => <span key={w} className="block mt-1 text-[13px] text-amber-800">{w}</span>)}
    </>
  )
}

function ConflictCard({ item, choice, onChoose, name, onName, nameProblem, nameTaken }: {
  item: ImportItem
  choice: ImportChoice | undefined
  onChoose: (c: ImportChoice) => void
  name: string
  onName: (n: string) => void
  nameProblem: string | null
  /** The file gives this recipe a name that another recipe in the library has. */
  nameTaken: boolean
}) {
  const { recipe, existing, status } = item
  const reason = status === 'duplicate' ? 'Finns flera gånger i det du läste in'
    : item.matchedBy === 'name' ? 'Samma namn som ett recept i biblioteket'
    : recipe.name && nameKey(recipe.name) !== nameKey(existing!.name) ? `Samma recept (ID) som ${existing!.name}`
    : 'Samma recept (ID) som i biblioteket'
  const changes = choice === 'replace' || choice === 'merge' ? importChanges(item, choice) : null
  const options = status === 'duplicate' ? CHOICES.filter(c => c.id === 'variant' || c.id === 'skip') : CHOICES
  const title = recipe.name || existing?.name || ''

  return (
    <div className="card p-4 space-y-3">
      <div>
        <h4 className="font-sans text-[15px] font-semibold tracking-normal text-ink">{title}</h4>
        <p className="text-[13px] text-ink-muted">{reason}</p>
        <Remarks item={item} />
      </div>
      <div role="radiogroup" aria-label={`Vad ska hända med ${title}?`} className="grid grid-cols-2 sm:flex gap-2">
        {options.map(c => (
          <button key={c.id} role="radio" aria-checked={choice === c.id} onClick={() => onChoose(c.id)} className={`chip justify-center ${choice === c.id ? 'chip-on' : 'chip-off'}`}>
            {c.label}
          </button>
        ))}
      </div>
      {changes && (
        <div className="text-[13px] space-y-1.5">
          <p className="text-ink-muted">
            {choice === 'replace' ? 'Den nya versionen ersätter din.' : 'Ditt behålls. Bara det som saknas fylls på.'}
          </p>
          {changes.length === 0 ? (
            <p className="text-ink-soft">Inget saknas, så receptet ändras inte.</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {changes.map(c => (
                <li key={c.label} className={`px-2 py-0.5 rounded-full ${c.loses ? 'bg-amber-100 text-amber-900' : 'bg-canvas text-ink-soft'}`}>{c.label}</li>
              ))}
            </ul>
          )}
          {choice === 'replace' && nameTaken && <p className="text-amber-800">Ett annat recept heter redan {recipe.name}.</p>}
        </div>
      )}
      {choice === 'variant' && (
        <div>
          <label htmlFor={`variant-${item.key}`} className="field-label">Variantens namn</label>
          <input
            id={`variant-${item.key}`} type="text" value={name} onChange={e => onName(e.target.value)}
            aria-invalid={!!nameProblem} className="field bg-canvas"
          />
          {nameProblem && <p role="alert" className="mt-1 text-[13px] text-red-700">{nameProblem}</p>}
        </div>
      )}
    </div>
  )
}
