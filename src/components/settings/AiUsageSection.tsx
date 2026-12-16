import { useEffect, useMemo, useRef, useState } from 'react'
import { estimateCost, loadAiUsage, summarize, useAiUsage } from '../../store/aiUsage'
import { modelRecord, useAiMemory } from '../../store/aiMemory'
import { useSettingsStore } from '../../store/settingsStore'
import { MATCH_TEST_MODELS, MODEL_LABEL, PRICE_WEIGHT, costPerRow, modelShares } from '../../utils/modelTest'
import SegmentedControl from '../common/SegmentedControl'
import type { AiFeature, AiUsageRecord, ShopId } from '../../types'

const LABEL: Record<AiFeature, string> = {
  match: 'Produktval i butikerna',
  cleanup: 'Städa inköpslistan',
  calibrate: 'Priser från kvitton',
  split: 'Tydligare steg',
  parts: 'Delmoment',
  improve: 'Förbättringsförslag',
  recipe: 'Tolka recept',
}

const SHOP_LABEL: Record<ShopId, string> = { ica: 'ICA', willys: 'Willys', mathem: 'Mathem' }

/** "YYYY-MM" for this month (offset 0) or an earlier one. Same UTC months as the log files. */
function monthKey(offset: number): string {
  const d = new Date()
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1))
  return m.toISOString().slice(0, 7)
}

const num = (n: number) => n.toLocaleString('sv-SE')
const pct = (n: number) => `${Math.round(n * 100)} %`
const usd = (n: number) => n.toLocaleString('sv-SE', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n < 0.1 ? 3 : 2 })

/** What the AI has cost and what saved AI results spared, per month, from ai-usage/ in the data repo. */
export default function AiUsageSection() {
  const [offset, setOffset] = useState<'0' | '-1'>('0')
  const month = monthKey(Number(offset))
  const [saved, setSaved] = useState<AiUsageRecord[] | null>(null)
  const pending = useAiUsage(s => s.pending)
  // Records seen waiting this session, so they stay listed after autosave writes them.
  const seen = useRef(new Map<string, AiUsageRecord>())
  for (const p of pending) seen.current.set(p.id, p)

  useEffect(() => {
    let live = true
    setSaved(null)
    loadAiUsage(month).then(r => { if (live) setSaved(r) })
    return () => { live = false }
  }, [month])

  const records = useMemo(() => {
    const all = new Map((saved ?? []).map(r => [r.id, r]))
    for (const r of seen.current.values()) if (r.at.startsWith(month)) all.set(r.id, r)
    return [...all.values()]
  }, [saved, pending, month])

  const rows = summarize(records)
  const total = rows.reduce((t, r) => ({
    calls: t.calls + r.calls, saved: t.saved + r.saved, cost: t.cost + r.cost, unknown: t.unknown || r.costUnknown,
  }), { calls: 0, saved: 0, cost: 0, unknown: false })

  const testing = (useSettingsStore(s => s.settings.matchModel) ?? 'auto') === 'auto'
  const outcomes = useAiMemory(s => s.outcomes)
  const test = useMemo(() => {
    const record = modelRecord(outcomes)
    const shares = modelShares(record)
    return MATCH_TEST_MODELS.map(model => {
      const r = record[model] ?? { ok: 0, bad: 0 }
      const calls = records.filter(c => c.feature === 'match' && !c.saved && c.model === model)
      const rows = calls.reduce((n, c) => n + (c.items ?? 0), 0)
      const cost = calls.reduce((n, c) => n + (estimateCost(c) ?? 0), 0)
      // Measured this month when there is something to measure, otherwise the list-price estimate the test uses.
      const listed = costPerRow(model)
      return {
        model, ...r, share: shares[model],
        per100: rows ? (cost / rows) * 100 : listed != null ? listed * 100 : null,
        measured: rows > 0,
      }
    })
  }, [outcomes, records])

  const memory = useAiMemory(s => s.products)
  const remembered = (Object.keys(memory) as ShopId[])
    .map(shop => [shop, Object.keys(memory[shop] ?? {}).length] as const)
    .filter(([, n]) => n > 0)

  return (
    <section className="card p-5">
      <h2 className="font-display text-lg font-bold text-ink mb-1">AI-användning</h2>
      <p className="text-xs text-ink-faint mb-4">
        Varje AI-anrop loggas med antal tokens i <code className="bg-line-soft px-1 rounded">ai-usage/</code> i datarepot,
        liksom svar som togs från tidigare AI-resultat i stället för ett nytt anrop.
      </p>

      <SegmentedControl
        ariaLabel="Månad"
        value={offset}
        onChange={setOffset}
        options={[{ id: '0', label: 'Den här månaden' }, { id: '-1', label: 'Förra månaden' }]}
      />

      {saved === null ? (
        <p className="text-sm text-ink-faint mt-4">Hämtar loggen…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-faint mt-4">Ingen AI-användning loggad {offset === '0' ? 'den här månaden' : 'förra månaden'}.</p>
      ) : (
        <>
          <p className="text-sm text-ink-soft mt-4">
            <span className="font-semibold text-ink">{num(total.calls)} anrop</span>
            {' · '}≈ {usd(total.cost)}{total.unknown ? ' + okänt' : ''}
            {total.saved > 0 && <> · <span className="text-brand-700">{num(total.saved)} svar utan nytt anrop</span></>}
          </p>
          <ul className="divide-y divide-line-soft mt-2">
            {rows.map(r => (
              <li key={r.feature} className="py-2 flex items-baseline gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-ink-soft">{LABEL[r.feature] ?? r.feature}</div>
                  <div className="text-xs text-ink-faint">
                    {num(r.calls)} anrop{r.feature === 'match' && r.calls > 0 ? ` för ${num(r.items)} rader` : ''}
                    {r.failed ? ` (${r.failed} misslyckade)` : ''}
                    {r.calls > 0 && ` · ${num(r.input)} in / ${num(r.output)} ut tokens`}
                    {r.saved > 0 && ` · ${num(r.saved)} återanvända`}
                  </div>
                </div>
                <div className="text-sm text-ink-muted tabular-nums">{r.costUnknown ? '?' : usd(r.cost)}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      {testing && (
        <div className="mt-4 rounded-2xl bg-canvas p-3">
          <h3 className="text-sm font-semibold text-ink">Modelltest för produktval</h3>
          <p className="text-xs text-ink-faint mt-0.5 mb-2">
            Med Automatiskt provas {MATCH_TEST_MODELS.map(m => MODEL_LABEL[m]).join(', ')}. När ni skickar en korg till
            butiken räknas AI-valen ni behöll och de ni ändrade. Billigare modeller väljs oftare: en modell som kostar dubbelt
            så mycket behöver få sina val behållna {Math.round(PRICE_WEIGHT * 100)} procentenheter oftare för att väljas före.
            Efter hand landar anropen hos den modell som ger bäst balans mellan behållna val och pris.
          </p>
          <ul className="space-y-1">
            {test.map(t => (
              <li key={t.model} className="text-xs text-ink-muted">
                <span className="font-semibold text-ink-soft">{MODEL_LABEL[t.model] ?? t.model}</span>
                {' · '}{t.ok + t.bad > 0 ? `${num(t.ok)} av ${num(t.ok + t.bad)} val behållna (${pct(t.ok / (t.ok + t.bad))})` : 'inga skickade val än'}
                {' · '}får nu ≈ {pct(t.share)} av anropen
                {t.per100 != null && ` · ≈ ${usd(t.per100)} per 100 rader${t.measured ? '' : ' (listpris)'}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {remembered.length > 0 && (
        <p className="text-xs text-ink-faint mt-3">
          Sparade AI-produktval: {remembered.map(([shop, n]) => `${SHOP_LABEL[shop]} ${n}`).join(', ')}.
          De återanvänds tills hushållets regler eller modellen ändras, eller tills "Hämta om alla".
        </p>
      )}
      <p className="text-xs text-ink-faint mt-3">
        Kostnaden är en uppskattning efter Anthropics listpriser (december 2026), i US-dollar.
      </p>
    </section>
  )
}
