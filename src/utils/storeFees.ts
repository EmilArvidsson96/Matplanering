/** Store fees on top of the products: delivery, picking and other service fees. */
import type { AppSettings, ShopId, StoreFees } from '../types'

/**
 * Rough starting points only: the stores change their fees, ICA sets them per
 * store, and delivery often depends on the time slot. The household edits
 * them under "Avgifter" on the shopping page.
 */
export const DEFAULT_FEES: Record<ShopId, StoreFees> = {
  ica: { delivery: 79, picking: 59, other: 0 },
  willys: { delivery: 99, picking: 59, other: 0 },
  mathem: { delivery: 59, picking: 0, other: 0, freeDeliveryOver: 700 },
}

export function feesOf(settings: AppSettings, shop: ShopId): StoreFees {
  return { ...DEFAULT_FEES[shop], ...settings.storeFees?.[shop] }
}

/** The fees for a cart of this size, split up and in total. */
export function feeBreakdown(fees: StoreFees, cartTotal: number): { delivery: number; picking: number; other: number; total: number; freeDelivery: boolean } {
  const freeDelivery = fees.freeDeliveryOver != null && fees.freeDeliveryOver > 0 && cartTotal >= fees.freeDeliveryOver
  const delivery = freeDelivery ? 0 : fees.delivery
  return { delivery, picking: fees.picking, other: fees.other, total: delivery + fees.picking + fees.other, freeDelivery }
}

/** The household has set its own fees for this store (not just the estimates). */
export const hasOwnFees = (settings: AppSettings, shop: ShopId) => !!settings.storeFees?.[shop]
