import type { Order, PlatformId, SyncState } from './types';

export interface PlatformHealth {
  platform: PlatformId;
  orderCount: number;
  firstDate: string | null;
  lastDate: string | null;
  lastSyncAt: string | null;
  /** % of delivered orders with bill_reconciled true. Null if there are no delivered orders yet. */
  reconciledPct: number | null;
  needsAttentionCount: number;
  needsAttentionOrderIds: string[];
  unmatchedLabels: string[];
}

export function computeDataHealth(
  orders: Order[],
  needsAttention: Array<{ platform: PlatformId; orderId: string }>,
  syncStates: SyncState[],
  platforms: PlatformId[],
): PlatformHealth[] {
  return platforms.map((platform) => {
    const platformOrders = orders.filter((o) => o.platform === platform);
    const dates = platformOrders
      .map((o) => o.placed_at)
      .filter((d): d is string => d !== null)
      .sort();
    const delivered = platformOrders.filter((o) => o.status === 'delivered');
    const reconciledCount = delivered.filter((o) => o.bill_reconciled).length;
    const state = syncStates.find((s) => s.platform === platform);
    const attention = needsAttention.filter((a) => a.platform === platform);

    return {
      platform,
      orderCount: platformOrders.length,
      firstDate: dates[0] ?? null,
      lastDate: dates.at(-1) ?? null,
      lastSyncAt: state?.lastOkAt ?? null,
      reconciledPct: delivered.length > 0 ? (reconciledCount / delivered.length) * 100 : null,
      needsAttentionCount: attention.length,
      needsAttentionOrderIds: attention.map((a) => a.orderId),
      unmatchedLabels: (state?.unmatchedLabels ?? []).slice(0, 10),
    };
  });
}
