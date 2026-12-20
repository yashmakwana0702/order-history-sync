import { rawStore } from './db';
import { adapters } from '../platforms/registry';
import type { Item, Order, PlatformId } from './types';

export interface NormalizedData {
  orders: Order[];
  items: Item[];
  needsAttention: Array<{ platform: PlatformId; orderId: string }>;
}

/** Derives every Order/Item row from raw by running each adapter's normalize(). */
export async function normalizeAll(): Promise<NormalizedData> {
  const rawOrders = await rawStore.getAll();
  const orders: Order[] = [];
  const items: Item[] = [];
  const needsAttention: Array<{ platform: PlatformId; orderId: string }> = [];

  for (const raw of rawOrders) {
    const adapter = adapters.find((a) => a.id === raw.platform);
    if (!adapter) continue;
    let result: ReturnType<typeof adapter.normalize>;
    try {
      result = adapter.normalize(raw);
    } catch {
      result = null;
    }
    if (!result) {
      needsAttention.push({ platform: raw.platform, orderId: raw.orderId });
      continue;
    }
    orders.push(result.order);
    items.push(...result.items);
  }

  return { orders, items, needsAttention };
}
