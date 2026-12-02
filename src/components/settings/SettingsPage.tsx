import { useState } from 'react'
import { useSettingsStore } from '../../store/settingsStore'
import { DEFAULT_CONVERSIONS } from '../../utils/unitConversions'
import type { AiModel } from '../../types'
import ReceiptCalibration from './ReceiptCalibration'
import ShoppingRulesSection from './ShoppingRulesSection'
import AiUsageSection from './AiUsageSection'
import { MATCH_TEST_MODELS, MODEL_LABEL } from '../../utils/modelTest'
import { AboutVersion } from '../whatsnew/WhatsNew'

export default function SettingsPage() {
  const { settings, update, addPantryItem, removePantryItem, addUnitConversion, removeUnitConversion, setRecipeSiteRule } = useSettingsStore()
  const learnedSites = Object.entries(settings.recipeSiteRules ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const [newPantry, setNewPantry] = useState('')
  const [newUnit, setNewUnit] = useState('')
  const [newHint, setNewHint] = useState('')
  const [newGrams, setNewGrams] = useState('')
  const [showDefaultConversions, setShowDefaultConversions] = useState(false)

  function addConversion() {
    const g = parseFloat(newGrams)
    if (!newUnit.trim() || isNaN(g) || g <= 0) return
    addUnitConversion({
      fromUnit: newUnit.trim(),
      ingredientHint: newHint.trim() || undefined,
      toGrams: g,
    })
    setNewUnit('')
    setNewHint('')
    setNewGrams('')
  }

  function addItem() {
    if (!newPantry.trim()) return
    addPantryItem(newPantry.trim())
    setNewPantry('')
  }

  return (
    <div className="max-w-2xl space-y-6">
      {/* Household */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-4">Hushåll</h2>
        <div className="flex items-center gap-3">
          <label className="text-sm text-ink-muted flex-1">
            Standard antal portioner per måltid
          </label>
          <div className="flex items-center gap-2">
            <button
              onClick={() => update({ defaultHouseholdSize: Math.max(1, settings.defaultHouseholdSize - 1) })}
              className="w-10 h-10 rounded-full bg-line-soft hover:bg-line font-bold text-lg leading-none flex items-center justify-center"
            >−</button>
            <span className="w-6 text-center font-semibold">{settings.defaultHouseholdSize}</span>
            <button
              onClick={() => update({ defaultHouseholdSize: settings.defaultHouseholdSize + 1 })}
              className="w-10 h-10 rounded-full bg-line-soft hover:bg-line font-bold text-lg leading-none flex items-center justify-center"
            >+</button>
          </div>
        </div>
      </section>

      {/* Budget */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-4">Budget</h2>
        <div className="flex items-center gap-3">
          <label className="text-sm text-ink-muted flex-1">
            Estimerad kostnad per portion (kr)
          </label>
          <input
            type="number"
            value={settings.costPerPortion}
            onChange={e => update({ costPerPortion: Number(e.target.value) })}
            className="field w-24 text-center"
          />
        </div>
      </section>

      {/* Pantry */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-1">Skafferi (alltid hemma)</h2>
        <p className="text-xs text-ink-faint mb-4">
          Ingredienser som alltid finns hemma och aldrig läggs till i inköpslistan automatiskt.
        </p>
        <div className="flex gap-2 mb-3">
          <input
            type="text"
            placeholder="T.ex. salt, olivolja…"
            value={newPantry}
            onChange={e => setNewPantry(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addItem()}
            className="flex-1 field focus:outline-none focus:ring-2 focus:ring-brand-300"
          />
          <button
            onClick={addItem}
            className="bg-brand-600 hover:bg-brand-700 text-white px-4 py-2 rounded-full text-sm font-medium"
          >
            Lägg till
          </button>
        </div>
        {settings.pantryItems.length === 0 ? (
          <p className="text-xs text-ink-faint italic">Inga varor i skafferiet än.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {settings.pantryItems.map(item => (
              <span
                key={item}
                className="flex items-center gap-1.5 bg-line-soft text-ink-soft text-sm px-3 py-1 rounded-full"
              >
                {item}
                <button
                  onClick={() => removePantryItem(item)}
                  className="text-ink-faint hover:text-red-400 text-xs leading-none"
                >✕</button>
              </span>
            ))}
          </div>
        )}
      </section>

      {/* Unit conversions */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-1">Enhetsomvandlare</h2>
        <p className="text-xs text-ink-faint mb-4">
          Används för att slå ihop ingredienser med olika enheter i inköpslistan.
          Lägg till egna regler som gäller specifika ingredienser, t.ex. hur mycket ett dl mjöl väger.
        </p>

        {/* Custom conversions */}
        <div className="flex flex-wrap gap-2 mb-3 items-end">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-ink-muted">Enhet</label>
            <input
              type="text"
              placeholder="t.ex. dl"
              value={newUnit}
              onChange={e => setNewUnit(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addConversion()}
              className="w-24 field focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-ink-muted">Ingrediens (valfritt)</label>
            <input
              type="text"
              placeholder="t.ex. mjöl"
              value={newHint}
              onChange={e => setNewHint(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addConversion()}
              className="w-32 field focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-ink-muted">Gram per enhet</label>
            <input
              type="number"
              placeholder="t.ex. 60"
              value={newGrams}
              onChange={e => setNewGrams(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && addConversion()}
              className="w-28 field focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
          </div>
          <button
            onClick={addConversion}
            className="bg-brand-600 hover:bg-brand-700 text-white px-4 py-2 rounded-full text-sm font-medium"
          >
            Lägg till
          </button>
        </div>

        {settings.unitConversions.length === 0 ? (
          <p className="text-xs text-ink-faint italic mb-3">Inga egna regler än.</p>
        ) : (
          <div className="space-y-1 mb-3">
            {settings.unitConversions.map(conv => (
              <div key={conv.id} className="flex items-center justify-between bg-canvas rounded-xl px-3 py-2">
                <span className="text-sm text-ink-soft">
                  1 {conv.fromUnit}
                  {conv.ingredientHint && (
                    <span className="text-ink-faint"> ({conv.ingredientHint})</span>
                  )}
                  {' '}= {conv.toGrams} g
                </span>
                <button
                  onClick={() => removeUnitConversion(conv.id)}
                  className="text-ink-faint hover:text-red-400 text-xs ml-2"
                >✕</button>
              </div>
            ))}
          </div>
        )}

        {/* Collapsible default conversions */}
        <button
          onClick={() => setShowDefaultConversions(v => !v)}
          className="text-xs text-ink-faint hover:text-ink-muted underline"
        >
          {showDefaultConversions ? 'Dölj' : 'Visa'} inbyggda omvandlingsregler
        </button>
        {showDefaultConversions && (
          <div className="mt-2 space-y-1 max-h-64 overflow-y-auto">
            {DEFAULT_CONVERSIONS.map(conv => (
              <div key={conv.id} className="text-xs text-ink-faint px-2 py-1 bg-canvas rounded-lg">
                1 {conv.fromUnit}
                {conv.ingredientHint && (
                  <span className="text-ink-faint"> ({conv.ingredientHint})</span>
                )}
                {' '}= {conv.toGrams} g
              </div>
            ))}
          </div>
        )}
      </section>

      {/* AI assistant */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-1">AI-assistent</h2>
        <p className="text-xs text-ink-faint mb-4">
          Används för att städa inköpslistan: slå ihop varor, kategorisera "Övrigt" och översätta engelska namn,
          samt för att tolka recept från okända sajter.
        </p>
        <div className="space-y-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-ink-muted">Anthropic API-nyckel</label>
            <input
              type="password"
              placeholder="sk-ant-…"
              value={settings.anthropicApiKey ?? ''}
              onChange={e => update({ anthropicApiKey: e.target.value })}
              className="field focus:outline-none focus:ring-2 focus:ring-brand-300"
            />
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm text-ink-muted flex-1">Modell</label>
            <select
              value={settings.aiModel ?? 'haiku'}
              onChange={e => update({ aiModel: e.target.value as AiModel })}
              className="field bg-white focus:outline-none focus:ring-2 focus:ring-brand-300"
            >
              <option value="haiku">Haiku (snabb, billig)</option>
              <option value="sonnet">Sonnet (balanserad)</option>
              <option value="opus">Opus (mest kapabel)</option>
            </select>
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm text-ink-muted flex-1">Modell för produktval</label>
            <select
              value={settings.matchModel ?? 'auto'}
              onChange={e => update({ matchModel: e.target.value })}
              className="field bg-white focus:outline-none focus:ring-2 focus:ring-brand-300"
            >
              <option value="auto">Automatiskt</option>
              {[...MATCH_TEST_MODELS, 'claude-opus-4-7'].map(m => (
                <option key={m} value={m}>{MODEL_LABEL[m] ?? m}</option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <AiUsageSection />

      <ShoppingRulesSection />

      {/* Recipe sites learned via AI */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-1">Inlärda receptsajter</h2>
        <p className="text-xs text-ink-faint mb-3">
          När ett recept från en okänd sajt tolkas med AI sparar appen hur sajten är uppbyggd,
          så att nästa recept därifrån hämtas utan AI. Ta bort en sajt om hämtningen börjat ge fel resultat.
        </p>
        {learnedSites.length === 0 ? (
          <p className="text-sm text-ink-faint">Inga sajter inlärda än.</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {learnedSites.map(([host, rule]) => (
              <li key={host} className="flex items-center gap-3 py-2">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-ink-soft truncate">{host}</div>
                  <div className="text-xs text-ink-faint truncate" title={rule.ingredientSelector}>
                    Inlärd {rule.learnedAt}{rule.instructionSelector ? ' · ingredienser + instruktioner' : ' · ingredienser'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRecipeSiteRule(host, null)}
                  className="text-xs text-ink-faint hover:text-red-500"
                >
                  Ta bort
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Receipt-based price calibration */}
      <ReceiptCalibration />

      {/* Info */}
      <section className="card p-5">
        <h2 className="font-display text-lg font-bold text-ink mb-3">Om appen</h2>
        <AboutVersion />
        <div className="space-y-1 text-sm text-ink-muted mt-3 pt-3 border-t border-line-soft">
          <p>Data sparas i GitHub-repot <code className="bg-line-soft px-1 rounded">EmilArvidsson96/matplanering-data</code>.</p>
          <p>Automatisk sparning sker 5 sekunder efter senaste ändring.</p>
        </div>
      </section>
    </div>
  )
}
