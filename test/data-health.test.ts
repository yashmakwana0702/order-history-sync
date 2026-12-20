import { describe, expect, it } from 'vitest';
import { computeDataHealth } from '../src/lib/data-health';
import type { SyncState } from '../src/lib/types';
import { dummyOrders } from './fixtures/dashboard/dummy-orders';

function syncState(overrides: Partial<SyncState>): SyncState {
  return {
    platform: 'zomato',
    mode: 'quick',
    status: 'idle',
    cursor: null,
    pagesDone: 1,
    ordersSeen: 2,
    startedAt: null,
    lastOkAt: '2026-12-10T10:00:00.000Z',
    lastError: null,
    newestPlacedAt: null,
    unmatchedLabels: [],
    ...overrides,
  };
}

describe('computeDataHealth', () => {
  it('reports per-platform order counts, date range, last sync, and reconciled %', () => {
    const result = computeDataHealth(
      dummyOrders,
      [],
      [syncState({ platform: 'zomato' })],
      ['zomato', 'swiggy', 'zepto'],
    );
    const zomato = result.find((r) => r.platform === 'zomato')!;
    expect(zomato.orderCount).toBe(2);
    expect(zomato.firstDate).toBe('2026-11-05T19:30:00+05:30');
    expect(zomato.lastDate).toBe('2026-12-02T13:15:00+05:30');
    expect(zomato.lastSyncAt).toBe('2026-12-10T10:00:00.000Z');
    expect(zomato.reconciledPct).toBe(100); // both zomato orders are delivered + reconciled
  });

  it('is null (not 0), for reconciledPct when there are no delivered orders yet', () => {
    const result = computeDataHealth(dummyOrders, [], [], ['swiggy']);
    const swiggy = result.find((r) => r.platform === 'swiggy')!;
    expect(swiggy.reconciledPct).toBeNull(); // the one swiggy order is cancelled, not delivered
  });

  it('surfaces needsAttention order ids per platform', () => {
    const result = computeDataHealth(
      dummyOrders,
      [
        { platform: 'blinkit', orderId: 'B1' },
        { platform: 'blinkit', orderId: 'B2' },
      ],
      [],
      ['blinkit'],
    );
    const blinkit = result.find((r) => r.platform === 'blinkit')!;
    expect(blinkit.needsAttentionCount).toBe(2);
    expect(blinkit.needsAttentionOrderIds).toEqual(['B1', 'B2']);
  });

  it('caps unmatchedLabels at 10', () => {
    const labels = Array.from({ length: 15 }, (_, i) => `Label ${i}`);
    const result = computeDataHealth(dummyOrders, [], [syncState({ platform: 'zepto', unmatchedLabels: labels })], ['zepto']);
    expect(result.find((r) => r.platform === 'zepto')!.unmatchedLabels).toHaveLength(10);
  });
});
