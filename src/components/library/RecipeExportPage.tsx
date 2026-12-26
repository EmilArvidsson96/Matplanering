import { useMemo, useState } from 'react'
import { Check, ClipboardCopy, Download, Search } from 'lucide-react'
import SubPage from '../common/SubPage'
import { exportFileName, exportRecipes, isUnfinished } from '../../utils/recipeTransfer'
import type { Dish } from '../../types'

type Scope = 'all' | 'shown' | 'unfinished' | 'pick'

const count = (n: number) => `${n} recept`

/** Choose which recipes to take out, then save them as a file or copy them (to paste into a chat). */
export default function RecipeExportPage({ dishes, shown, single, onClose }: {
  dishes: Dish[]
  /** The recipes the library's search and filters show right now. */
  shown?: Dish[]
  /** Opened from one recipe: only that one, nothing to choose. */
  single?: Dish
  onClose: () => void
}) {
  const sorted = useMemo(() => [...dishes].sort((a, b) => a.name.localeCompare(b.name, 'sv')), [dishes])
  const unfinished = sorted.filter(isUnfinished)
  const isFiltered = !!shown && shown.length > 0 && shown.length < dishes.length
  const [scope, setScope] = useState<Scope>(isFiltered ? 'shown' : 'all')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [done, setDone] = useState<'copied' | 'saved' | 'error' | null>(null)

  const chosen = single ? [single]
    : scope === 'all' ? sorted
    : scope === 'shown' ? shown ?? []
    : scope === 'unfinished' ? unfinished
    : sorted.filter(d => picked.has(d.id))

  const scopes: { id: Scope; label: string; info: string }[] = [
    { id: 'all', label: 'Alla recept', info: count(dishes.length) },
    ...(isFiltered ? [{ id: 'shown' as const, label: 'De som visas nu', info: `${count(shown!.length)} med din sökning och dina filter` }] : []),
    ...(unfinished.length > 0 ? [{ id: 'unfinished' as const, label: 'Ofärdiga recept', info: `${count(unfinished.length)} utan ingredienser eller steg` }] : []),
    { id: 'pick', label: 'Välj själv', info: scope === 'pick' && picked.size > 0 ? `${picked.size} ${picked.size === 1 ? 'valt' : 'valda'}` : 'Ett eller flera recept' },
  ]

  function save() {
    const url = URL.createObjectURL(new Blob([exportRecipes(chosen)], { type: 'application/json' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: exportFileName(chosen) })
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setDone('saved')
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportRecipes(chosen))
      setDone('copied')
    } catch {
      setDone('error')
    }
  }

  const q = query.trim().toLowerCase()

  return (
    <SubPage
      title={single ? single.name : 'Exportera recept'}
      subtitle={single ? 'Exportera recept' : undefined}
      onClose={onClose}
      footer={
        <div className="space-y-2">
          {done && (
            <p role={done === 'error' ? 'alert' : 'status'} className={`text-sm text-center ${done === 'error' ? 'text-red-700' : 'text-brand-700'}`}>
              {done === 'copied' ? `${count(chosen.length)} ${chosen.length === 1 ? 'kopierat' : 'kopierade'}. Klistra in i Claude.`
                : done === 'saved' ? `${count(chosen.length)} ${chosen.length === 1 ? 'sparat' : 'sparade'} som ${exportFileName(chosen)}.`
                : 'Det gick inte att kopiera. Ladda ner filen i stället.'}
            </p>
          )}
          <div className="flex gap-2.5">
            <button onClick={copy} disabled={chosen.length === 0} className="btn-secondary flex-1 flex items-center justify-center gap-2 disabled:opacity-40">
              <ClipboardCopy className="w-4 h-4" /> Kopiera
            </button>
            <button onClick={save} disabled={chosen.length === 0} className="btn-primary flex-1 flex items-center justify-center gap-2 disabled:opacity-40">
              <Download className="w-4 h-4" /> Ladda ner
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {!single && (
          <div role="radiogroup" aria-label="Vilka recept" className="card overflow-hidden divide-y divide-line-soft">
            {scopes.map(s => (
              <button
                key={s.id}
                role="radio"
                aria-checked={scope === s.id}
                onClick={() => { setScope(s.id); setDone(null) }}
                className="w-full px-4 min-h-[60px] py-2 flex items-center gap-3 text-left hover:bg-canvas/60"
              >
                <span className={`w-5 h-5 rounded-full shrink-0 ${scope === s.id ? 'border-[6px] border-brand-600' : 'border-2 border-ink-faint'}`} />
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold text-ink">{s.label}</span>
                  <span className="block text-[13px] text-ink-muted">{s.info}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {!single && scope === 'pick' && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-ink-muted" />
              <input
                type="text" aria-label="Sök recept" placeholder="Sök recept…" value={query}
                onChange={e => setQuery(e.target.value)}
                className="field rounded-full pl-11"
              />
            </div>
            <ul className="card overflow-hidden divide-y divide-line-soft">
              {sorted.filter(d => !q || d.name.toLowerCase().includes(q)).map(d => {
                const on = picked.has(d.id)
                return (
                  <li key={d.id}>
                    <button
                      role="checkbox"
                      aria-checked={on}
                      onClick={() => {
                        setPicked(p => { const n = new Set(p); on ? n.delete(d.id) : n.add(d.id); return n })
                        setDone(null)
                      }}
                      className="w-full px-4 min-h-[48px] py-2 flex items-center gap-3 text-left hover:bg-canvas/60"
                    >
                      <span className={`w-5 h-5 rounded-md shrink-0 flex items-center justify-center ${on ? 'bg-brand-600 text-white' : 'border-2 border-ink-faint'}`}>
                        {on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                      </span>
                      <span className="flex-1 min-w-0 text-[15px] text-ink">{d.name}</span>
                      {isUnfinished(d) && <span className="text-xs text-ink-muted shrink-0">ofärdigt</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        <div className="rounded-3xl bg-mint text-mint-ink p-4 text-sm leading-relaxed">
          <p className="font-semibold">Förbättra recepten med Claude</p>
          <p className="mt-1">
            Ge Claude filen eller klistra in det du kopierat, och berätta vad du vill ha hjälp med. Reglerna för formatet
            och vad varje recept saknar står med. Läs sedan in svaret under Bibliotek, Importera.
          </p>
        </div>
      </div>
    </SubPage>
  )
}
