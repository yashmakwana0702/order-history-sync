import { describe, expect, it } from 'vitest';
import {
  feesVsDiscountsByMonth,
  foodVsGroceryShareByMonth,
  hourWeekdayHeatmap,
  monthlySpendByPlatform,
  topMerchantsBySpend,
} from '../src/lib/chart-data';
import { dummyOrders } from './fixtures/dashboard/dummy-orders';

describe('monthlySpendByPlatform', () => {
  it('buckets spend by month, one series per platform', () => {
    const { months, byPlatform } = monthlySpendByPlatform(dummyOrders);
    expect(months).toEqual(['2026-11', '2026-12']);
    expect(byPlatform.zomato).toEqual([435, 235]); // Z1 in Nov, Z2 in Dec
    expect(byPlatform.zepto).toEqual([0, 500]); // ZP1 in Dec
  });
});

describe('feesVsDiscountsByMonth', () => {
  it('sums fees as positive and discounts as negative', () => {
    const { months, fees, discounts } = feesVsDiscountsByMonth(dummyOrders);
    const novIndex = months.indexOf('2026-11');
    // Nov: Z1 (delivery 30 + platform 10) + S1 (delivery 40 + platform 5) = 85
    expect(fees[novIndex]).toBe(85);
    // Nov: Z1 discount 40 + S1 discount 50 = -90
    expect(discounts[novIndex]).toBe(-90);
  });
});

describe('topMerchantsBySpend', () => {
  it('sorts descending and respects the limit', () => {
    const result = topMerchantsBySpend(dummyOrders, 2);
    expect(result).toHaveLength(2);
    expect(result[0].spend).toBeGreaterThanOrEqual(result[1].spend);
  });

  it('uses Order.merchant directly, which is already the platform name for grocery', () => {
    const result = topMerchantsBySpend(dummyOrders.filter((o) => o.platform === 'zepto'));
    expect(result).toEqual([{ merchant: 'Zepto', spend: 500 }]);
  });
});

describe('hourWeekdayHeatmap', () => {
  it('reads the hour and weekday from the IST-offset string, not the runtime local timezone', () => {
    // 2026-11-05 is a Thursday (weekday 4); the string says 19:00 IST regardless of system TZ.
    const { counts } = hourWeekdayHeatmap(dummyOrders.filter((o) => o.order_id === 'Z1'));
    expect(counts[4][19]).toBe(1);
    const total = counts.flat().reduce((a, b) => a + b, 0);
    expect(total).toBe(1);
  });
});

describe('foodVsGroceryShareByMonth', () => {
  it('computes a 0-100 percentage split per month that sums to 100', () => {
    const { months, foodPct, groceryPct } = foodVsGroceryShareByMonth(dummyOrders);
    for (let i = 0; i < months.length; i++) {
      expect(foodPct[i] + groceryPct[i]).toBeCloseTo(100);
    }
    const decIndex = months.indexOf('2026-12');
    // Dec: Z2 (food, 235) + ZP1 (grocery, 500) = 735 total; food share ~32%
    expect(foodPct[decIndex]).toBeCloseTo((235 / 735) * 100);
  });
});
