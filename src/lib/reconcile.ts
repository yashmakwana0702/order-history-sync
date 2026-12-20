import type { Order } from './types';

const FEE_FIELDS = [
  'delivery_fee',
  'packing_fee',
  'platform_fee',
  'handling_fee',
  'small_cart_fee',
  'surge_fee',
  'taxes',
  'tip',
  'donation',
  'other_fees',
] as const satisfies ReadonlyArray<keyof Order>;

/** item_total − discount + fees + taxes + tip within ₹1 of total_paid. */
export function computeBillReconciled(
  order: Pick<Order, 'item_total' | 'discount' | 'total_paid'> & Partial<Order>,
): boolean {
  if (order.item_total === null || order.item_total === undefined) return false;
  let sum = order.item_total - (order.discount ?? 0);
  for (const field of FEE_FIELDS) {
    const value = order[field];
    if (typeof value === 'number') sum += value;
  }
  return Math.abs(sum - order.total_paid) <= 1;
}
