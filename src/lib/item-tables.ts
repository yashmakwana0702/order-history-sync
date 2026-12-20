import type { Item, PlatformId } from './types';

export interface ItemAggregate {
  platform: PlatformId;
  name: string;
  totalSpend: number;
  totalQuantity: number;
}

/** Groups by platform + lowercased name, so "Milk" and "milk" count as one row. */
function groupItems(items: Item[]): ItemAggregate[] {
  const byKey = new Map<string, ItemAggregate>();
  for (const item of items) {
    const key = `${item.platform}:${item.name.toLowerCase()}`;
    const existing = byKey.get(key);
    const spend = item.line_total ?? 0;
    if (existing) {
      existing.totalSpend += spend;
      existing.totalQuantity += item.quantity;
    } else {
      byKey.set(key, { platform: item.platform, name: item.name, totalSpend: spend, totalQuantity: item.quantity });
    }
  }
  return [...byKey.values()];
}

export function topItemsBySpend(items: Item[], limit = 20): ItemAggregate[] {
  return groupItems(items)
    .sort((a, b) => b.totalSpend - a.totalSpend)
    .slice(0, limit);
}

export function topItemsByQuantity(items: Item[], limit = 20): ItemAggregate[] {
  return groupItems(items)
    .sort((a, b) => b.totalQuantity - a.totalQuantity)
    .slice(0, limit);
}
