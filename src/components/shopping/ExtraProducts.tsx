import { Minus, Plus, X } from 'lucide-react'
import { AnimatedUl } from '../common/Animated'
import type { ExtraProduct } from '../../types'

/** What the extras UI needs from a Mathem, ICA or Willys snapshot. */
export interface ExtraSnap {
  productId: string | number
  name: string
  packSize: string
  price: number
  imageUrl?: string
}

const kr = (n: number) => Number.isFinite(n) ? `${Math.round(n)} kr` : ''

/** "+ Klämmis päron ×2, Klämmis mango" under the row's product. */
export function ExtrasSummary({ extras }: { extras?: ExtraProduct<ExtraSnap>[] }) {
  const list = (extras ?? []).filter(x => x.quantity > 0)
  if (list.length === 0) return null
  return (
    <span className="block text-[11px] text-ink-soft truncate">
      + {list.map(x => `${x.product.name}${x.quantity > 1 ? ` ×${x.quantity}` : ''}`).join(', ')}
    </span>
  )
}

/** The extra products on a row, with quantity and remove. */
export function ExtrasEditor<P extends ExtraSnap>({ extras, onChange }: {
  extras?: ExtraProduct<P>[]
  onChange: (next: ExtraProduct<P>[] | undefined) => void
}) {
  const list = extras ?? []
  if (list.length === 0) return null
  const set = (i: number, quantity: number) => {
    const next = quantity <= 0 ? list.filter((_, j) => j !== i) : list.map((x, j) => j === i ? { ...x, quantity } : x)
    onChange(next.length ? next : undefined)
  }
  return (
    <div className="space-y-1">
      <p className="text-[11.5px] font-semibold tracking-wider uppercase text-ink-muted">Också på den här raden</p>
      <AnimatedUl className="divide-y divide-line-soft">
        {list.map((x, i) => (
          <li key={String(x.product.productId)} className="flex items-center gap-2 py-1">
            {x.product.imageUrl
              ? <img src={x.product.imageUrl} alt="" loading="lazy" className="w-8 h-8 object-contain rounded-lg bg-white shrink-0" />
              : <span className="w-8 h-8 rounded-lg bg-line-soft shrink-0" />}
            <span className="flex-1 min-w-0">
              <span className="block text-[13px] truncate">{x.product.name}</span>
              <span className="block text-[11px] text-ink-muted truncate">{x.product.packSize} · {kr(x.product.price * x.quantity)}</span>
            </span>
            <button onClick={() => set(i, x.quantity - 1)} aria-label={`Färre ${x.product.name}`} className="w-8 h-8 rounded-full bg-canvas hover:bg-line flex items-center justify-center shrink-0">
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-5 text-center text-sm font-semibold">{x.quantity}</span>
            <button onClick={() => set(i, x.quantity + 1)} aria-label={`Fler ${x.product.name}`} className="w-8 h-8 rounded-full bg-canvas hover:bg-line flex items-center justify-center shrink-0">
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button onClick={() => set(i, 0)} aria-label={`Ta bort ${x.product.name}`} className="w-8 h-8 rounded-full text-ink-faint hover:text-red-700 hover:bg-red-50 flex items-center justify-center shrink-0">
              <X className="w-4 h-4" />
            </button>
          </li>
        ))}
      </AnimatedUl>
    </div>
  )
}

/** The "+" next to a search hit: buy this one too, on the same row. */
export function AddExtraButton({ name, added, onAdd }: { name: string; added: boolean; onAdd: () => void }) {
  return (
    <button
      onClick={onAdd}
      disabled={added}
      title={added ? 'Finns redan på raden' : 'Köp den här också'}
      aria-label={added ? `${name} finns redan på raden` : `Köp ${name} också`}
      className="w-9 h-9 rounded-full bg-canvas hover:bg-brand-50 hover:text-brand-700 text-ink-muted flex items-center justify-center shrink-0 disabled:opacity-30"
    >
      <Plus className="w-4 h-4" />
    </button>
  )
}

/** Add one more product to the extras (or one more pack of it). */
export function addExtra<P extends ExtraSnap>(extras: ExtraProduct<P>[] | undefined, p: P): ExtraProduct<P>[] {
  const list = extras ?? []
  return list.some(x => x.product.productId === p.productId)
    ? list.map(x => x.product.productId === p.productId ? { ...x, quantity: x.quantity + 1 } : x)
    : [...list, { product: p, quantity: 1 }]
}

/** Drop a product from the extras (it became the row's main product). */
export function withoutExtra<P extends ExtraSnap>(extras: ExtraProduct<P>[] | undefined, id: string | number): ExtraProduct<P>[] | undefined {
  const next = (extras ?? []).filter(x => x.product.productId !== id)
  return next.length ? next : undefined
}
