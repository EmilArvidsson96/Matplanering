import { useEffect, useState } from 'react'
import type { ShopId, ShoppingItem } from '../../types'
import { useWeekStore } from '../../store/weekStore'
import { matchAcross, shopLabel, type MatchResult } from '../../store/crossMatch'

const SHOPS: ShopId[] = ['ica', 'willys', 'mathem']

/**
 * "Samma vara i: ICA · Willys": find this row's product in another store, so
 * a product picked with care in one store can be price-compared in the others.
 */
export default function CrossMatchButtons({ item, from, product, quantity }: {
  item: ShoppingItem
  from: ShopId
  product: { name: string; packSize: string } | null
  quantity: number
}) {
  const [busy, setBusy] = useState<ShopId | null>(null)
  const [result, setResult] = useState<MatchResult | null>(null)
  useEffect(() => { setResult(null) }, [item.id, product?.name])
  if (!product) return null

  async function run(shop: ShopId) {
    setBusy(shop)
    setResult(null)
    try {
      const [r] = await matchAcross({
        weekId: useWeekStore.getState().activeWeekId, item, from, product: product!, quantity, force: true, only: shop,
      })
      setResult(r)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-[12px] text-ink-muted mr-0.5">Matcha samma vara i</span>
        {SHOPS.filter(s => s !== from).map(s => (
          <button
            key={s}
            onClick={() => run(s)}
            disabled={!!busy}
            className="h-8 px-3 rounded-full bg-canvas hover:bg-line text-[12px] font-semibold text-brand-700 disabled:opacity-50"
          >
            {busy === s ? 'Söker…' : shopLabel(s)}
          </button>
        ))}
      </div>
      {result && (
        <p role="status" className={`text-[12px] ${result.status === 'matched' ? 'text-brand-700' : 'text-ink-muted'}`}>
          {result.status === 'matched'
            ? `${shopLabel(result.shop)}: ${result.name}`
            : `Hittade ingen motsvarighet hos ${shopLabel(result.shop)}. Sök själv när du har bytt butik.`}
        </p>
      )}
    </div>
  )
}
