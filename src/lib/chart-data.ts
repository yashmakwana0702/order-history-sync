import type { Category, Order, PlatformId } from './types';

export interface MonthlySeries {
  months: string[]; // "YYYY-MM", sorted ascending
  byPlatform: Partial<Record<PlatformId, number[]>>; // aligned to `months`
}

function monthKey(placedAt: string | null): string | null {
  return placedAt ? placedAt.slice(0, 7) : null;
}

function sortedMonths(keys: Iterable<string>): string[] {
  return [...new Set(keys)].sort();
}

/** Monthly spend (total_paid), one series per platform, for a stacked bar chart. */
export function monthlySpendByPlatform(orders: Order[]): MonthlySeries {
  const withMonth = orders
    .map((o) => ({ month: monthKey(o.placed_at), order: o }))
    .filter((o): o is { month: string; order: Order } => o.month !== null);
  const months = sortedMonths(withMonth.map((o) => o.month));
  const monthIndex = new Map(months.map((m, i) => [m, i]));

  const byPlatform: Partial<Record<PlatformId, number[]>> = {};
  for (const { month, order } of withMonth) {
    const series = (byPlatform[order.platform] ??= months.map(() => 0));
    series[monthIndex.get(month)!] += order.total_paid;
  }
  return { months, byPlatform };
}

export interface FeesVsDiscounts {
  months: string[];
  fees: number[]; // >= 0, aligned to `months`
  discounts: number[]; // <= 0 (negated), aligned to `months`, for "below zero"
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

export function feesVsDiscountsByMonth(orders: Order[]): FeesVsDiscounts {
  const withMonth = orders
    .map((o) => ({ month: monthKey(o.placed_at), order: o }))
    .filter((o): o is { month: string; order: Order } => o.month !== null);
  const months = sortedMonths(withMonth.map((o) => o.month));
  const monthIndex = new Map(months.map((m, i) => [m, i]));

  const fees = months.map(() => 0);
  const discounts = months.map(() => 0);
  for (const { month, order } of withMonth) {
    const i = monthIndex.get(month)!;
    for (const field of FEE_FIELDS) {
      const value = order[field];
      if (typeof value === 'number') fees[i] += value;
    }
    if (order.discount !== null) discounts[i] -= order.discount;
  }
  return { months, fees, discounts };
}

export interface MerchantSpend {
  merchant: string;
  spend: number;
}

/** Top N merchants by spend. For grocery orders, Order.merchant is already the platform name. */
export function topMerchantsBySpend(orders: Order[], limit = 15): MerchantSpend[] {
  const byMerchant = new Map<string, number>();
  for (const order of orders) {
    byMerchant.set(order.merchant, (byMerchant.get(order.merchant) ?? 0) + order.total_paid);
  }
  return [...byMerchant.entries()]
    .map(([merchant, spend]) => ({ merchant, spend }))
    .sort((a, b) => b.spend - a.spend)
    .slice(0, limit);
}

export interface HourWeekdayCounts {
  /** counts[weekday][hour], weekday 0 = Sunday. */
  counts: number[][];
}

/**
 * Reads weekday/hour straight out of the "YYYY-MM-DDTHH:MM:SS+05:30" string,
 * never through Date's local-timezone getters — those would silently shift
 * by the runtime's own timezone instead of the IST one already baked in.
 */
function istWeekdayAndHour(placedAt: string): { weekday: number; hour: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):/.exec(placedAt);
  if (!m) return null;
  const [, y, mo, d, h] = m;
  const weekday = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay();
  return { weekday, hour: Number(h) };
}

export function hourWeekdayHeatmap(orders: Order[]): HourWeekdayCounts {
  const counts = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const order of orders) {
    if (!order.placed_at) continue;
    const parts = istWeekdayAndHour(order.placed_at);
    if (!parts) continue;
    counts[parts.weekday][parts.hour] += 1;
  }
  return { counts };
}

export interface FoodGroceryShare {
  months: string[];
  foodPct: number[]; // 0-100, aligned to `months`
  groceryPct: number[]; // 100 - foodPct
}

/** 100% stacked: food vs grocery share of spend per month, by order.category. */
export function foodVsGroceryShareByMonth(orders: Order[]): FoodGroceryShare {
  const withMonth = orders
    .map((o) => ({ month: monthKey(o.placed_at), order: o }))
    .filter((o): o is { month: string; order: Order } => o.month !== null);
  const months = sortedMonths(withMonth.map((o) => o.month));
  const monthIndex = new Map(months.map((m, i) => [m, i]));

  const byCategory: Record<Category, number[]> = {
    food: months.map(() => 0),
    grocery: months.map(() => 0),
  };
  for (const { month, order } of withMonth) {
    byCategory[order.category][monthIndex.get(month)!] += order.total_paid;
  }

  const foodPct = months.map((_, i) => {
    const total = byCategory.food[i] + byCategory.grocery[i];
    return total > 0 ? (byCategory.food[i] / total) * 100 : 0;
  });
  return { months, foodPct, groceryPct: foodPct.map((p) => 100 - p) };
}
