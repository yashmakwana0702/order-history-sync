import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformCallError } from '../src/lib/errors';
import type { Adapter, Order, RawOrder, Stub } from '../src/lib/types';

const { rawData, syncData } = vi.hoisted(() => ({
  rawData: new Map<string, RawOrder>(),
  syncData: new Map<string, unknown>(),
}));

vi.mock('../src/lib/db', () => ({
  rawStore: {
    get: vi.fn(async (platform: string, orderId: string) => rawData.get(`${platform}:${orderId}`)),
    put: vi.fn(async (order: RawOrder) => {
      rawData.set(`${order.platform}:${order.orderId}`, order);
    }),
    getAll: vi.fn(async () => [...rawData.values()]),
    getAllForPlatform: vi.fn(async (platform: string) => [...rawData.values()].filter((r) => r.platform === platform)),
  },
  syncStore: {
    get: vi.fn(async (platform: string) => syncData.get(platform)),
    put: vi.fn(async (state: { platform: string }) => {
      syncData.set(state.platform, state);
    }),
    getAll: vi.fn(async () => [...syncData.values()]),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  rawData.clear();
  syncData.clear();
});

function stub(orderId: string): Stub {
  return { orderId, placedAt: '2026-01-01T00:00:00+05:30', statusRaw: 'DELIVERED', raw: { orderId } };
}

const dummyOrder: Order = {
  platform: 'zomato',
  category: 'food',
  order_id: 'x',
  placed_at: '2026-01-01T00:00:00+05:30',
  status: 'delivered',
  status_raw: 'DELIVERED',
  merchant: 'Test',
  item_total: 100,
  discount: null,
  coupon_code: null,
  delivery_fee: null,
  packing_fee: null,
  platform_fee: null,
  handling_fee: null,
  small_cart_fee: null,
  surge_fee: null,
  taxes: null,
  tip: null,
  donation: null,
  other_fees: null,
  total_paid: 100,
  payment_method: null,
  n_lines: 0,
  n_units: 0,
  address_label: null,
  bill_reconciled: true,
  parser_version: 1,
};

/** page 0: [A, B] -> cursor 1; page 1: [C, D] -> cursor 2; page 2: [E] -> end. */
const PAGES: Record<number, { stubs: Stub[]; next: number | null }> = {
  0: { stubs: [stub('A'), stub('B')], next: 1 },
  1: { stubs: [stub('C'), stub('D')], next: 2 },
  2: { stubs: [stub('E')], next: null },
};

function makeFlakyAdapter(): Adapter {
  let tabLostTriggered = false;
  return {
    id: 'zomato',
    category: 'food',
    origin: 'https://fake.test',
    tabMatch: 'https://fake.test/*',
    parserVersion: 1,
    needsDetail: () => false,
    normalize: () => ({ order: dummyOrder, items: [] }),
    async listPage(_ctx, cursor) {
      const page = (cursor as number | null) ?? 0;
      // The tab is "closed" partway through the first run, exactly once, on page 1.
      if (page === 1 && !tabLostTriggered) {
        tabLostTriggered = true;
        throw new PlatformCallError('tab_lost', 'tab closed mid-run');
      }
      return PAGES[page];
    },
  };
}

function stubChrome(): void {
  vi.stubGlobal('chrome', {
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 1 }]),
      get: vi.fn().mockResolvedValue({ status: 'complete', url: 'https://fake.test/' }),
      remove: vi.fn().mockResolvedValue(undefined),
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: { local: { set: vi.fn().mockResolvedValue(undefined) } },
  });
}

describe('tab lost mid-run, then Resume', () => {
  it('pauses with tab_lost keeping the cursor, then resume finishes with no duplicate or missing orderIds', async () => {
    stubChrome();
    const adapter = makeFlakyAdapter();
    const { runSync, resumeSync } = await import('../src/sw/orchestrator');

    const firstResult = await runSync(adapter, 'full');
    expect(firstResult.status).toBe('paused');

    const pausedState = syncData.get('zomato') as { status: string; cursor: number; lastError: { class: string } };
    expect(pausedState.status).toBe('paused');
    expect(pausedState.lastError.class).toBe('tab_lost');
    expect(pausedState.cursor).toBe(1); // checkpointed after page 0, before the page-1 failure

    // Page 0 already landed before the failure.
    expect([...rawData.keys()].sort()).toEqual(['zomato:A', 'zomato:B']);

    const resumedResult = await resumeSync(adapter);
    expect(resumedResult.status).toBe('idle');

    const finalState = syncData.get('zomato') as { status: string; cursor: unknown };
    expect(finalState.status).toBe('idle');
    expect(finalState.cursor).toBeNull();

    const orderIds = [...rawData.values()].map((r) => r.orderId).sort();
    expect(orderIds).toEqual(['A', 'B', 'C', 'D', 'E']); // no duplicates, nothing missing
  });
});

describe('Pause', () => {
  it('stops between pages, keeping the cursor, once requestPause() is called', async () => {
    stubChrome();
    const { runSync, requestPause } = await import('../src/sw/orchestrator');

    const adapter: Adapter = {
      id: 'zomato',
      category: 'food',
      origin: 'https://fake.test',
      tabMatch: 'https://fake.test/*',
      parserVersion: 1,
      needsDetail: () => false,
      normalize: () => ({ order: dummyOrder, items: [] }),
      // Simulates the user clicking Pause while page 0's calls are in flight.
      listPage: async (_ctx, cursor) => {
        const page = (cursor as number | null) ?? 0;
        if (page === 0) requestPause('zomato');
        return PAGES[page];
      },
    };

    const result = await runSync(adapter, 'full');

    expect(result.status).toBe('paused');
    const state = syncData.get('zomato') as { status: string; cursor: number };
    expect(state.status).toBe('paused');
    expect(state.cursor).toBe(1); // checkpointed after page 0, then paused before page 1
    expect([...rawData.keys()].sort()).toEqual(['zomato:A', 'zomato:B']);
  });
});
