import { describe, expect, it } from 'vitest';
import { topItemsByQuantity, topItemsBySpend } from '../src/lib/item-tables';
import type { Item } from '../src/lib/types';

function item(overrides: Partial<Item>): Item {
  return {
    platform: 'zomato',
    order_id: 'O1',
    line_no: 1,
    name: 'Item',
    sku: null,
    pack_label: null,
    quantity: 1,
    unit_price: 10,
    line_total: 10,
    mrp: null,
    diet: null,
    tags: '',
    category: null,
    ...overrides,
  };
}

describe('item-tables grouping', () => {
  const items: Item[] = [
    item({ order_id: 'O1', name: 'Milk', quantity: 2, line_total: 60 }),
    item({ order_id: 'O2', name: 'milk', quantity: 1, line_total: 30 }), // same item, different case
    item({ order_id: 'O3', name: 'Bread', quantity: 5, line_total: 25 }),
  ];

  it('groups by platform + lowercased name', () => {
    const bySpend = topItemsBySpend(items);
    const milk = bySpend.find((i) => i.name.toLowerCase() === 'milk')!;
    expect(milk.totalSpend).toBe(90);
    expect(milk.totalQuantity).toBe(3);
  });

  it('sorts by spend descending for topItemsBySpend', () => {
    const result = topItemsBySpend(items);
    expect(result[0].name.toLowerCase()).toBe('milk'); // 90
    expect(result[1].name).toBe('Bread'); // 25
  });

  it('sorts by quantity descending for topItemsByQuantity', () => {
    const result = topItemsByQuantity(items);
    expect(result[0].name).toBe('Bread'); // qty 5
    expect(result[1].name.toLowerCase()).toBe('milk'); // qty 3
  });

  it('respects the limit', () => {
    expect(topItemsBySpend(items, 1)).toHaveLength(1);
  });
});
