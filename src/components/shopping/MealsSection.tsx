import { useState } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import type { PlannedMeal, ShoppingItem } from '../../types'
import { shoppingMeals } from '../../store/shoppingSync'
import { setMealShopping } from '../../store/shoppingActions'
import { isExtraMeal } from '../../utils/weekUtils'
import { ExtraTypeIcon } from '../steps/ExtraCookingSection'
import { Collapse } from '../common/Animated'

const COLLAPSED_KEY = 'matplan.meals.collapsed'

function readCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
}

/**
 * "Rätter på listan": the week's meals, whose ingredients go on the list on
 * their own. Tapping one leaves its ingredients out (or puts them back).
 */
export default function MealsSection({ meals, items }: { meals: PlannedMeal[]; items: ShoppingItem[] }) {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const list = shoppingMeals(meals)
  if (list.length === 0) return null

  function toggle() {
    setCollapsed(c => {
      try { localStorage.setItem(COLLAPSED_KEY, c ? '0' : '1') } catch { /* only a convenience */ }
      return !c
    })
  }
  const shopped = list.filter(m => !m.skipShopping).length
  /** Rows on the list that this meal needs. */
  const rowsFor = (m: PlannedMeal) =>
    items.filter(i => !i.deletedAt && !i.isExcluded && i.sources?.some(s => s.mealId === m.id)).length

  return (
    <section aria-labelledby="ratter-rubrik" className="card overflow-hidden">
      <div className="flex items-center gap-2 pl-4 pr-1.5 py-1.5">
        <h2 id="ratter-rubrik" className="flex-1 min-w-0 text-[15px] font-bold">
          Rätter på listan <span className="text-[13px] font-medium text-ink-muted">{shopped} av {list.length}</span>
        </h2>
        <button
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-controls="ratter-lista"
          aria-label={collapsed ? 'Visa' : 'Minimera'}
          title={collapsed ? 'Visa' : 'Minimera'}
          className="w-11 h-11 rounded-full flex items-center justify-center text-ink-muted hover:bg-canvas"
        >
          <ChevronDown className={`w-5 h-5 transition-transform ${collapsed ? '' : 'rotate-180'}`} />
        </button>
      </div>

      <Collapse open={!collapsed} id="ratter-lista">
        <p className="px-4 -mt-1 text-[12.5px] text-ink-muted">Tryck på en rätt för att ta bort dess varor från listan, eller lägga tillbaka dem.</p>
        <ul className="flex flex-wrap gap-2 px-4 pt-2.5 pb-4">
          {list.map(m => {
            const shop = !m.skipShopping
            const n = rowsFor(m)
            return (
              <li key={m.id} className="min-w-0 max-w-full">
                <button
                  onClick={() => setMealShopping(m, !shop)}
                  aria-pressed={shop}
                  title={shop ? `${n} ${n === 1 ? 'vara' : 'varor'} på listan. Tryck för att inte handla till ${m.name}.` : `Handlas inte. Tryck för att lägga tillbaka.`}
                  className={`chip max-w-full ${shop ? 'chip-off' : 'bg-canvas border-transparent text-ink-muted hover:bg-line-soft'}`}
                >
                  {shop
                    ? <Check className="w-4 h-4 text-brand-600 shrink-0" strokeWidth={3} />
                    : <Plus className="w-4 h-4 shrink-0" />}
                  {isExtraMeal(m) && <ExtraTypeIcon type={m.extraType ?? 'frys'} className="w-3.5 h-3.5 text-ink-muted shrink-0" />}
                  <span className={`truncate ${shop ? 'font-medium' : 'line-through'}`}>{m.name}</span>
                  {shop && <span className="text-[12.5px] text-ink-muted tabular-nums">{n}</span>}
                </button>
              </li>
            )
          })}
        </ul>
      </Collapse>
    </section>
  )
}
