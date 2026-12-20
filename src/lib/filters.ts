import type { Category, Item, Order, OrderStatus, PlatformId } from './types';

export interface DashboardFilters {
  /** Inclusive, "YYYY-MM-DD". Null = no lower bound. */
  dateFrom: string | null;
  /** Inclusive, "YYYY-MM-DD". Null = no upper bound. */
  dateTo: string | null;
  /** Empty/null = every platform. */
  platforms: PlatformId[] | null;
  category: Category | 'all';
  /** Empty/null = every status. */
  statuses: OrderStatus[] | null;
}

export function defaultFilters(): DashboardFilters {
  return { dateFrom: null, dateTo: null, platforms: null, category: 'all', statuses: ['delivered'] };
}

function orderKey(order: Pick<Order, 'platform' | 'order_id'>): string {
  return `${order.platform}:${order.order_id}`;
}

export function buildItemsByOrderKey(items: Item[]): Map<string, Item[]> {
  const map = new Map<string, Item[]>();
  for (const item of items) {
    const key = `${item.platform}:${item.order_id}`;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

/**
 * An order matches a category filter if its own category does, OR any of its
 * line items override to that category (Zepto Cafe lines inside a grocery order).
 */
function matchesCategory(order: Order, itemsByOrderKey: Map<string, Item[]>, category: Category | 'all'): boolean {
  if (category === 'all') return true;
  if (order.category === category) return true;
  const items = itemsByOrderKey.get(orderKey(order)) ?? [];
  return items.some((item) => item.category === category);
}

export function filterOrders(orders: Order[], itemsByOrderKey: Map<string, Item[]>, filters: DashboardFilters): Order[] {
  return orders.filter((order) => {
    if (filters.platforms && filters.platforms.length > 0 && !filters.platforms.includes(order.platform)) {
      return false;
    }
    if (filters.statuses && filters.statuses.length > 0 && !filters.statuses.includes(order.status)) {
      return false;
    }
    const day = order.placed_at?.slice(0, 10) ?? null;
    if (filters.dateFrom && (!day || day < filters.dateFrom)) return false;
    if (filters.dateTo && (!day || day > filters.dateTo)) return false;
    if (!matchesCategory(order, itemsByOrderKey, filters.category)) return false;
    return true;
  });
}

/** Items belonging to exactly the given (already-filtered) orders. */
export function itemsForOrders(items: Item[], orders: Order[]): Item[] {
  const keys = new Set(orders.map((o) => orderKey(o)));
  return items.filter((item) => keys.has(orderKey(item)));
}
