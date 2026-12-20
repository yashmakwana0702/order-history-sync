import type { Order } from './types';

export interface Kpis {
  totalPaid: number;
  orderCount: number;
  avgOrder: number | null;
  totalDiscounts: number | null;
  totalFees: number | null;
  totalTips: number | null;
}

const FEE_FIELDS = [
  'delivery_fee',
  'platform_fee',
  'handling_fee',
  'packing_fee',
  'small_cart_fee',
  'surge_fee',
  'other_fees',
] as const satisfies ReadonlyArray<keyof Order>;

/** Null fees count as 0 in every sum; a KPI is null only when every order's value was null. */
export function computeKpis(orders: Order[]): Kpis {
  const totalPaid = orders.reduce((sum, o) => sum + o.total_paid, 0);
  const orderCount = orders.length;

  let discountSum = 0;
  let sawDiscount = false;
  let feeSum = 0;
  let sawFee = false;
  let tipSum = 0;
  let sawTip = false;

  for (const order of orders) {
    if (order.discount !== null) {
      discountSum += order.discount;
      sawDiscount = true;
    }
    for (const field of FEE_FIELDS) {
      const value = order[field];
      if (typeof value === 'number') {
        feeSum += value;
        sawFee = true;
      }
    }
    if (order.tip !== null) {
      tipSum += order.tip;
      sawTip = true;
    }
  }

  return {
    totalPaid,
    orderCount,
    avgOrder: orderCount > 0 ? totalPaid / orderCount : null,
    totalDiscounts: sawDiscount ? discountSum : null,
    totalFees: sawFee ? feeSum : null,
    totalTips: sawTip ? tipSum : null,
  };
}
