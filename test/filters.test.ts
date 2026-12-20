import { describe, expect, it } from 'vitest';
import { buildItemsByOrderKey, defaultFilters, filterOrders, itemsForOrders } from '../src/lib/filters';
import { dummyItems, dummyOrders } from './fixtures/dashboard/dummy-orders';

describe('filterOrders', () => {
  it('defaults to delivered-only, excluding cancelled orders', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), defaultFilters());
    expect(result.map((o) => o.order_id).sort()).toEqual(['Z1', 'Z2', 'ZP1']);
  });

  it('filters by platform', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), {
      ...defaultFilters(),
      platforms: ['zomato'],
    });
    expect(result.map((o) => o.order_id).sort()).toEqual(['Z1', 'Z2']);
  });

  it('filters by date range (inclusive)', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), {
      ...defaultFilters(),
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    });
    expect(result.map((o) => o.order_id).sort()).toEqual(['Z2', 'ZP1']);
  });

  it('matches category by order.category', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), {
      ...defaultFilters(),
      statuses: null,
      category: 'grocery',
    });
    expect(result.map((o) => o.order_id)).toEqual(['ZP1']);
  });

  it('matches category by a line item override (Zepto Cafe inside a grocery order)', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), {
      ...defaultFilters(),
      category: 'food',
    });
    // ZP1 is category "grocery" at the order level, but has a "food" line item
    expect(result.map((o) => o.order_id).sort()).toContain('ZP1');
    expect(result.map((o) => o.order_id).sort()).toContain('Z1');
  });

  it('with statuses: null, includes every status', () => {
    const result = filterOrders(dummyOrders, buildItemsByOrderKey(dummyItems), {
      ...defaultFilters(),
      statuses: null,
    });
    expect(result).toHaveLength(dummyOrders.length);
  });
});

describe('itemsForOrders', () => {
  it('keeps only items belonging to the given orders', () => {
    const narrowed = dummyOrders.filter((o) => o.order_id !== 'ZP1');
    const result = itemsForOrders(dummyItems, narrowed);
    expect(result).toHaveLength(0);
  });

  it('keeps all items when their order is included', () => {
    const narrowed = dummyOrders.filter((o) => o.order_id === 'ZP1');
    const result = itemsForOrders(dummyItems, narrowed);
    expect(result).toHaveLength(2);
  });
});
