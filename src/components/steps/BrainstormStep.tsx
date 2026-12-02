import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { RotateCcw, ChevronRight, ChevronDown, X, Snowflake, Plus, Pencil } from 'lucide-react'
import { v4 as uuid } from 'uuid'
import { useWeekStore, activeWeek } from '../../store/weekStore'
import { useLibraryStore } from '../../store/libraryStore'
import {
  totalPlannedPortions,
  totalNeededPortions,
  remainderPortions,
  mealTotalPortions,
  resolveComponentPortions,
  eatenMeals,
} from '../../utils/weekUtils'
import ExtraCookingSection from './ExtraCookingSection'
import DishPicker from './DishPicker'
import DishEditor from '../library/DishEditor'
import type { Dish, PlannedMeal, MealComponent, TemporaryIngredient, ShoppingCategory } from '../../types'

import { CATEGORY_ORDER, CATEGORY_LABELS, categoryFor } from '../../data/categories'
import { useSettingsStore } from '../../store/settingsStore'

export default function BrainstormStep() {
  const store       = useWeekStore()
  const week        = activeWeek(store)
  const { dishes }  = useLibraryStore()
  const navigate    = useNavigate()
  const [showPicker, setShowPicker]   = useState(false)
  const [editingId, setEditingId]     = useState<string | null>(null)
  const [newName, setNewName]         = useState('')
  const [addMode, setAddMode]         = useState<'free' | 'library' | null>(null)
  const [dishTarget, setDishTarget]   = useState<{ dish: Dish | null; mealId: string; componentId: string | null; componentName: string } | null>(null)
  const [componentPickerMealId, setComponentPickerMealId] = useState<string | null>(null)

  function openDishEditor(meal: PlannedMeal, componentId?: string) {
    const comp = componentId
      ? meal.components.find(c => c.id === componentId)
      : meal.components[0]
    const dish = comp?.dishId ? dishes.find(d => d.id === comp.dishId) ?? null : null
    setDishTarget({ dish, mealId: meal.id, componentId: comp?.id ?? null, componentName: comp?.name ?? meal.name })
  }

  function handleDishSaved(savedId: string) {
    if (dishTarget && !dishTarget.dish && dishTarget.componentId) {
      store.updateMealComponent(dishTarget.mealId, dishTarget.componentId, { dishId: savedId })
    }
    // The recipe's ingredients may have changed: the shopping list follows.
    store.syncShopping()
    setDishTarget(null)
  }

  const needed   = totalNeededPortions(week.schedule)
  const planned  = totalPlannedPortions(week.meals)
  const rester   = remainderPortions(week.meals)
  const total    = planned + rester
  const leftover = total - needed
  const portionsOk = needed > 0 && leftover >= 0

  function markDoneAndNext() {
    store.markStepCompleted('brainstorm')
    navigate('/planera?steg=schema')
  }

  function addFreeText() {
    if (!newName.trim()) return
    const name = newName.trim()
    store.addMeal({
      name,
      components: [{ id: uuid(), dishId: null, name, portionsMode: 'own', portions: week.householdSize * 2 }],
      isRemainder: false,
      notes: '', usesIngredientsFromHome: '', temporaryIngredients: [],
    })
    setNewName('')
    setAddMode(null)
  }

  function addFromLibrary(dish: Dish) {
    store.addMeal({
      name: dish.name,
      components: [{ id: uuid(), dishId: dish.id, name: dish.name, portionsMode: 'own', portions: week.householdSize * 2 }],
      isRemainder: false,
      notes: '', usesIngredientsFromHome: '', temporaryIngredients: [],
    })
    setShowPicker(false)
  }

  function addRemainder() {
    store.addMeal({
      name: 'Rester',
      components: [{ id: uuid(), dishId: null, name: 'Rester', portionsMode: 'own', portions: week.householdSize }],
      isRemainder: true,
      notes: '', usesIngredientsFromHome: '', temporaryIngredients: [],
    })
  }

  function addComponentFromLibrary(dish: Dish) {
    if (!componentPickerMealId) return
    const meal = week.meals.find(m => m.id === componentPickerMealId)
    const defaultPortions = meal ? Math.max(1, Math.round(mealTotalPortions(meal) / 2)) : week.householdSize
    store.addMealComponent(componentPickerMealId, {
      dishId: dish.id, name: dish.name, portionsMode: 'own', portions: defaultPortions,
    })
    setComponentPickerMealId(null)
  }

  // All dishIds across all meals' components (to mark "this week" in pickers)
  const allWeekDishIds = week.meals
    .flatMap(m => m.components.map(c => c.dishId))
    .filter(Boolean) as string[]

  return (
    <div className="space-y-5">
      {/* Portion counter */}
      <div className={`rounded-3xl p-4 flex flex-wrap gap-4 items-center shadow-sm
        ${leftover < 0 ? 'bg-red-50' : leftover > needed * 0.3 ? 'bg-amber-50' : 'bg-brand-50'}`}
      >
        <Stat label="Behövs" value={needed} />
        <Stat label="Planerat" value={planned} />
        {rester > 0 && <Stat label="Rester" value={rester} />}
        <div className="border-l border-line pl-4">
          <Stat
            label={leftover < 0 ? 'Saknas' : 'Över'}
            value={Math.abs(leftover)}
            color={leftover < 0 ? 'text-red-700' : leftover === 0 ? 'text-brand-600' : 'text-amber-600'}
          />
        </div>
        {leftover < 0 && (
          <p className="w-full text-xs text-red-700 -mt-2">
            Du behöver planera {Math.abs(leftover)} portioner till.
          </p>
        )}
      </div>

      {/* Meal list */}
      <div className="space-y-2">
        {eatenMeals(week.meals).length === 0 && (
          <p className="text-sm text-ink-muted py-4 text-center">
            Inga rätter planerade än. Lägg till nedan!
          </p>
        )}
        {eatenMeals(week.meals).map(meal => {
          const primaryComp = meal.components[0]
          const primaryDish = primaryComp?.dishId ? dishes.find(d => d.id === primaryComp.dishId) : null
          const missingIngredients = primaryDish && primaryDish.ingredients.length === 0
          return (
            <MealRow
              key={meal.id}
              meal={meal}
              dishes={dishes}
              missingIngredients={!!missingIngredients}
              isEditing={editingId === meal.id}
              onEdit={() => setEditingId(editingId === meal.id ? null : meal.id)}
              onUpdate={p => store.updateMeal(meal.id, p)}
              onDelete={() => store.deleteMeal(meal.id)}
              onOpenDish={(componentId) => openDishEditor(meal, componentId)}
              onScaleTotal={n => store.scaleMealToTotal(meal.id, n)}
              onAddComponentFromLibrary={() => setComponentPickerMealId(meal.id)}
              onAddComponentFreeText={(name) => store.addMealComponent(meal.id, {
                dishId: null, name, portionsMode: 'own',
                portions: Math.max(1, Math.round(mealTotalPortions(meal) / 2)),
              })}
              onUpdateComponent={(cid, patch) => store.updateMealComponent(meal.id, cid, patch)}
              onRemoveComponent={(cid) => store.removeMealComponent(meal.id, cid)}
            />
          )
        })}
      </div>

      {/* Add controls */}
      <div className="card p-5 space-y-3">
        <button
          onClick={() => { setAddMode(null); setShowPicker(true) }}
          className="btn-primary w-full"
        >
          <Plus className="w-[18px] h-[18px]" /> Välj från biblioteket
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => setAddMode(addMode === 'free' ? null : 'free')}
            aria-pressed={addMode === 'free'}
            className={addMode === 'free' ? 'btn-secondary bg-ink text-white border-ink hover:bg-ink-soft' : 'btn-secondary'}
          >
            <Pencil className="w-4 h-4" /> Skriv fritt
          </button>
          <button
            onClick={addRemainder}
            className="btn-secondary text-amber-800"
            title="Lägg till rester från förra veckan"
          >
            <RotateCcw className="w-4 h-4" /> Rester
          </button>
        </div>

        {addMode === 'free' && (
          <div className="flex gap-2">
            <input
              autoFocus
              type="text"
              placeholder="Namn på rätten…"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addFreeText()}
              className="flex-1 field focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
            <button
              onClick={addFreeText}
              className="bg-brand-600 hover:bg-brand-700 text-white px-4 py-2 rounded-full text-sm font-medium"
            >
              Lägg till
            </button>
          </div>
        )}
      </div>

      {/* Baking & cooking for the freezer */}
      <ExtraCookingSection />

      {/* Add meal from library picker */}
      {showPicker && (
        <DishPicker
          onSelect={addFromLibrary}
          onClose={() => setShowPicker(false)}
          weekMealIds={allWeekDishIds}
        />
      )}

      {/* Add component from library picker */}
      {componentPickerMealId && (
        <DishPicker
          onSelect={addComponentFromLibrary}
          onClose={() => setComponentPickerMealId(null)}
          weekMealIds={allWeekDishIds}
        />
      )}

      {dishTarget && (
        <DishEditor
          dish={dishTarget.dish}
          initialName={dishTarget.dish ? undefined : dishTarget.componentName}
          onClose={() => setDishTarget(null)}
          onSaved={handleDishSaved}
        />
      )}

      {/* Next-step CTA */}
      {eatenMeals(week.meals).length > 0 && (
        <div className="flex items-center justify-between gap-3 card p-4">
          {portionsOk ? (
            <p className="text-sm text-brand-700 font-medium">Portioner täcker veckan ✓</p>
          ) : (
            <p className="text-sm text-amber-700">
              {needed > 0
                ? `${Math.abs(leftover)} portioner saknas fortfarande`
                : 'Inga måltider i schemat ännu'}
            </p>
          )}
          <button
            onClick={markDoneAndNext}
            className={`flex items-center gap-2 font-semibold px-5 py-2.5 rounded-full transition-colors text-sm shrink-0
              ${portionsOk
                ? 'bg-brand-600 hover:bg-brand-700 text-white'
                : 'bg-line-soft hover:bg-line-soft text-ink-soft'}`}
          >
            {portionsOk ? 'Klar – gå till schema' : 'Forcera & gå till schema'}
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div className="text-center">
      <div className={`text-2xl font-bold ${color ?? 'text-ink'}`}>{value}</div>
      <div className="text-xs text-ink-muted">{label}</div>
    </div>
  )
}

function MealRow({
  meal, dishes, missingIngredients, isEditing, onEdit, onUpdate, onDelete, onOpenDish,
  onScaleTotal, onAddComponentFromLibrary, onAddComponentFreeText, onUpdateComponent, onRemoveComponent,
}: {
  meal: PlannedMeal
  dishes: Dish[]
  missingIngredients: boolean
  isEditing: boolean
  onEdit: () => void
  onUpdate: (p: Partial<PlannedMeal>) => void
  onDelete: () => void
  onOpenDish: (componentId?: string) => void
  onScaleTotal: (n: number) => void
  onAddComponentFromLibrary: () => void
  onAddComponentFreeText: (name: string) => void
  onUpdateComponent: (componentId: string, patch: Partial<MealComponent>) => void
  onRemoveComponent: (componentId: string) => void
}) {
  const [freeTextComp, setFreeTextComp] = useState('')
  const [showFreeTextComp, setShowFreeTextComp] = useState(false)

  const totalPortions = mealTotalPortions(meal)
  const ownCount = meal.components.filter(c => c.portionsMode === 'own').length
  const isMulti = meal.components.length > 1

  function addTempIngredient() {
    const ing: TemporaryIngredient = {
      id: uuid(), name: '', amount: '', unit: '', category: 'övrigt',
    }
    onUpdate({ temporaryIngredients: [...(meal.temporaryIngredients ?? []), ing] })
  }

  function updateTempIngredient(id: string, patch: Partial<TemporaryIngredient>) {
    const { settings, setCategoryOverride } = useSettingsStore.getState()
    onUpdate({
      temporaryIngredients: (meal.temporaryIngredients ?? []).map(i => {
        if (i.id !== id) return i
        const next = { ...i, ...patch }
        if (patch.name !== undefined && i.category === 'övrigt') {
          next.category = categoryFor(patch.name, 'övrigt', settings.categoryOverrides)
        }
        if (patch.category && i.name.trim()) setCategoryOverride(i.name, patch.category)
        return next
      }),
    })
  }

  function removeTempIngredient(id: string) {
    onUpdate({
      temporaryIngredients: (meal.temporaryIngredients ?? []).filter(i => i.id !== id),
    })
  }

  function submitFreeTextComp() {
    if (!freeTextComp.trim()) return
    onAddComponentFreeText(freeTextComp.trim())
    setFreeTextComp('')
    setShowFreeTextComp(false)
  }

  function togglePortionsMode(comp: MealComponent) {
    if (comp.portionsMode === 'own') {
      // Switch to 'total' — only if there will still be at least one 'own' left
      if (ownCount <= 1) return
      onUpdateComponent(comp.id, { portionsMode: 'total' })
    } else {
      // Switch back to 'own' — restore previous portions value (= current total as default)
      onUpdateComponent(comp.id, { portionsMode: 'own', portions: totalPortions })
    }
  }

  function canRemoveComponent(comp: MealComponent): boolean {
    if (meal.components.length <= 1) return false
    if (comp.portionsMode === 'own' && ownCount <= 1) return false
    return true
  }

  return (
    <div className={`bg-white rounded-xl border transition-all
      ${meal.isRemainder ? 'border-amber-200' : 'border-line'}`}
    >
      {/* Main row */}
      <div className="flex items-start gap-2 p-3">
        {/* Remainder toggle */}
        <button
          onClick={() => onUpdate({ isRemainder: !meal.isRemainder })}
          title={meal.isRemainder ? 'Markerat som rester' : 'Markera som rester'}
          className={`shrink-0 mt-0.5 transition-colors ${meal.isRemainder ? 'text-amber-500' : 'text-ink-faint hover:text-ink-faint'}`}
        >
          <RotateCcw className="w-4 h-4" />
        </button>

        {/* Name + secondary component chips */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => onOpenDish()}
              className="font-medium text-sm text-ink text-left hover:text-brand-600 transition-colors"
            >
              {meal.name}
            </button>

            {missingIngredients && (
              <button
                onClick={() => onOpenDish()}
                className="text-xs bg-amber-50 text-amber-600 border border-amber-200 px-2 py-0.5 rounded-full hover:bg-amber-100 transition-colors"
                title="Inga ingredienser konfigurerade – klicka för att konfigurera"
              >
                inga ingredienser
              </button>
            )}

            {(meal.freezePortions ?? 0) > 0 && (
              <span
                className="inline-flex items-center gap-1 text-xs bg-sky-50 text-sky-700 border border-sky-100 px-2 py-0.5 rounded-full"
                title={`Laga ${meal.freezePortions} portioner extra till frysen`}
              >
                <Snowflake className="w-3 h-3" />+{meal.freezePortions}
              </span>
            )}
          </div>

          {/* Secondary component chips — always visible */}
          {isMulti && (
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {meal.components.slice(1).map(comp => {
                const effectivePortions = resolveComponentPortions(comp, totalPortions)
                return (
                  <button
                    key={comp.id}
                    onClick={() => onOpenDish(comp.id)}
                    className="flex items-center gap-1 text-xs bg-line-soft hover:bg-brand-50 hover:text-brand-700 text-ink-muted rounded-full px-2.5 py-1 transition-colors"
                    title={comp.dishId ? 'Öppna recept' : 'Koppla till recept'}
                  >
                    <span className="font-medium">{comp.name}</span>
                    <span className={`${comp.portionsMode === 'total' ? 'text-blue-400' : 'text-ink-faint'}`}>
                      · {effectivePortions}p
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Right controls: portions + expand + delete */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => onScaleTotal(totalPortions - 1)}
            className="w-9 h-9 shrink-0 rounded-full bg-line-soft hover:bg-line text-sm font-bold leading-none flex items-center justify-center"
          >−</button>
          <span className="w-6 text-center text-sm font-semibold">{totalPortions}</span>
          <button
            onClick={() => onScaleTotal(totalPortions + 1)}
            className="w-9 h-9 shrink-0 rounded-full bg-line-soft hover:bg-line text-sm font-bold leading-none flex items-center justify-center"
          >+</button>
          <span className="text-xs text-ink-muted ml-0.5">port.</span>

          {/* Expand toggle — large tap target */}
          <button
            onClick={onEdit}
            className="p-2 -mr-1 text-ink-faint hover:text-ink-muted transition-colors ml-0.5"
            title={isEditing ? 'Dölj detaljer' : 'Visa detaljer'}
          >
            <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isEditing ? 'rotate-180' : ''}`} />
          </button>

          {/* Delete */}
          <button
            onClick={onDelete}
            className="p-2 -mr-1 text-ink-faint hover:text-red-400 transition-colors"
            title="Ta bort"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Expanded section */}
      {isEditing && (
        <div className="px-3 pb-3 space-y-3 border-t border-line-soft pt-2">

          {/* Multi-component name editor */}
          {isMulti && (
            <input
              type="text"
              placeholder="Namn på kombinationen…"
              value={meal.name}
              onChange={e => onUpdate({ name: e.target.value })}
              className="w-full border border-line rounded-full px-3 py-1.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
          )}

          {/* Components */}
          <div className="space-y-1.5">
            {isMulti && (
              <span className="text-xs font-medium text-ink-muted">Kombinationer</span>
            )}

            {meal.components.map(comp => {
              const compDish = comp.dishId ? dishes.find(d => d.id === comp.dishId) : null
              const effectivePortions = resolveComponentPortions(comp, totalPortions)
              const canRemove = canRemoveComponent(comp)
              const canSwitchToTotal = ownCount > 1 || comp.portionsMode === 'total'

              return (
                <div key={comp.id} className="flex items-center gap-2 bg-canvas rounded-lg px-2 py-1.5">
                  {/* Component name / dish link */}
                  <button
                    onClick={() => onOpenDish(comp.id)}
                    className="flex-1 text-left text-sm text-ink hover:text-brand-600 truncate font-medium min-w-0"
                    title={compDish ? 'Öppna recept' : 'Koppla till recept i biblioteket'}
                  >
                    {comp.name}
                    {!comp.dishId && (
                      <span className="ml-1 text-xs font-normal text-ink-faint">(fritext)</span>
                    )}
                  </button>

                  {/* Portions mode toggle */}
                  {isMulti && (
                    <button
                      onClick={() => togglePortionsMode(comp)}
                      disabled={!canSwitchToTotal && comp.portionsMode === 'own'}
                      title={comp.portionsMode === 'total' ? 'Klicka för att sätta egna portioner' : 'Klicka för att följa totalen'}
                      className={`text-xs px-2 py-0.5 rounded-full border shrink-0 transition-colors
                        ${comp.portionsMode === 'total'
                          ? 'bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100'
                          : 'bg-line-soft border-line text-ink-muted hover:bg-line-soft'
                        } disabled:opacity-40 disabled:cursor-not-allowed`}
                    >
                      {comp.portionsMode === 'total' ? `= ${effectivePortions}` : 'egna'}
                    </button>
                  )}

                  {/* Portion stepper — only for 'own' mode */}
                  {comp.portionsMode === 'own' && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => onUpdateComponent(comp.id, { portions: Math.max(1, comp.portions - 1) })}
                        className="w-9 h-9 shrink-0 rounded-full bg-line-soft hover:bg-line text-xs font-bold flex items-center justify-center"
                      >−</button>
                      <span className="w-5 text-center text-sm font-semibold">{comp.portions}</span>
                      <button
                        onClick={() => onUpdateComponent(comp.id, { portions: comp.portions + 1 })}
                        className="w-9 h-9 shrink-0 rounded-full bg-line-soft hover:bg-line text-xs font-bold flex items-center justify-center"
                      >+</button>
                    </div>
                  )}

                  {/* Remove component */}
                  {canRemove && (
                    <button
                      onClick={() => onRemoveComponent(comp.id)}
                      className="text-ink-faint hover:text-red-400 text-sm shrink-0"
                    >✕</button>
                  )}
                </div>
              )
            })}

            {/* Add component controls */}
            <div className="flex gap-2 flex-wrap pt-0.5">
              <button
                onClick={onAddComponentFromLibrary}
                className="text-xs text-brand-600 hover:text-brand-800 font-medium border border-brand-200 hover:bg-brand-50 px-2.5 py-1 rounded-lg"
              >
                + Kombinera med bibliotek
              </button>
              <button
                onClick={() => setShowFreeTextComp(v => !v)}
                className="text-xs text-ink-muted hover:text-ink font-medium border border-line hover:bg-canvas px-2.5 py-1 rounded-lg"
              >
                + Kombinera fritext
              </button>
            </div>

            {showFreeTextComp && (
              <div className="flex gap-2">
                <input
                  autoFocus
                  type="text"
                  placeholder="Namn på extra rätt eller sås…"
                  value={freeTextComp}
                  onChange={e => setFreeTextComp(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && submitFreeTextComp()}
                  className="flex-1 border border-line rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-300"
                />
                <button
                  onClick={submitFreeTextComp}
                  className="bg-brand-600 hover:bg-brand-700 text-white px-3 py-1.5 rounded-full text-sm font-medium"
                >
                  Lägg till
                </button>
              </div>
            )}
          </div>

          {/* Extra portions for the freezer */}
          {!meal.isRemainder && (
            <div className="flex items-center gap-2 bg-sky-50 rounded-lg px-2 py-1.5">
              <Snowflake className="w-3.5 h-3.5 text-sky-500 shrink-0" />
              <span className="flex-1 text-xs text-sky-800">
                Laga extra till frysen
                {(meal.freezePortions ?? 0) > 0 && (
                  <span className="text-sky-600"> · totalt {totalPortions + (meal.freezePortions ?? 0)} port. lagas</span>
                )}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => onUpdate({ freezePortions: Math.max(0, (meal.freezePortions ?? 0) - 1) })}
                  className="w-9 h-9 shrink-0 rounded-full bg-white border border-sky-200 hover:bg-sky-100 text-xs font-bold flex items-center justify-center"
                >−</button>
                <span className="w-5 text-center text-sm font-semibold">{meal.freezePortions ?? 0}</span>
                <button
                  onClick={() => onUpdate({ freezePortions: (meal.freezePortions ?? 0) + 1 })}
                  className="w-9 h-9 shrink-0 rounded-full bg-white border border-sky-200 hover:bg-sky-100 text-xs font-bold flex items-center justify-center"
                >+</button>
                <span className="text-xs text-sky-700 ml-0.5">port.</span>
              </div>
            </div>
          )}

          {/* Notes & home ingredients */}
          <input
            type="text"
            placeholder="Notering…"
            value={meal.notes}
            onChange={e => onUpdate({ notes: e.target.value })}
            className="w-full border border-line rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-300"
          />
          <input
            type="text"
            placeholder="Ingredienser jag använder hemifrån…"
            value={meal.usesIngredientsFromHome}
            onChange={e => onUpdate({ usesIngredientsFromHome: e.target.value })}
            className="w-full border border-line rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-300"
          />

          {/* Temporary ingredients */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium text-ink-muted">Tillfälliga ingredienser (för den här veckan)</span>
              <button onClick={addTempIngredient} className="text-xs text-brand-600 hover:text-brand-800 font-medium">
                + Lägg till
              </button>
            </div>
            {(meal.temporaryIngredients ?? []).map(ing => (
              <div key={ing.id} className="flex flex-wrap gap-1.5 mb-1 items-center bg-canvas rounded-lg p-1.5">
                <input
                  placeholder="Ingrediens"
                  value={ing.name}
                  onChange={e => updateTempIngredient(ing.id, { name: e.target.value })}
                  className="flex-1 min-w-[100px] border border-line rounded px-2 py-1 text-xs"
                />
                <input
                  placeholder="Mängd"
                  value={ing.amount}
                  onChange={e => updateTempIngredient(ing.id, { amount: e.target.value })}
                  className="w-16 border border-line rounded px-2 py-1 text-xs"
                />
                <input
                  placeholder="Enhet"
                  value={ing.unit}
                  onChange={e => updateTempIngredient(ing.id, { unit: e.target.value })}
                  className="w-14 border border-line rounded px-2 py-1 text-xs"
                />
                <select
                  value={ing.category}
                  onChange={e => updateTempIngredient(ing.id, { category: e.target.value as ShoppingCategory })}
                  className="border border-line rounded px-1 py-1 text-xs bg-white"
                >
                  {CATEGORY_ORDER.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                </select>
                <button onClick={() => removeTempIngredient(ing.id)} className="text-ink-faint hover:text-red-500">✕</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
