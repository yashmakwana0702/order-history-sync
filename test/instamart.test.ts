import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { instamartAdapter, isInstamartRefusal } from '../src/platforms/instamart';
import type { AdapterContext, PageFetchResult, RawOrder } from '../src/lib/types';

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'instamart', name), 'utf-8');
}

function makeCtx(responses: Record<string, string>): AdapterContext {
  return {
    pageFetch: async (req): Promise<PageFetchResult> => {
      const key = Object.keys(responses).find((k) => req.url.includes(k));
      if (!key) throw new Error(`no fixture mapped for ${req.url}`);
      return { status: 200, body: responses[key] };
    },
    readCookie: async () => null,
    readLocalStorage: async () => null,
    reloadTab: async () => {},
    headers: {},
    sleep: async () => {},
    log: () => {},
  };
}

describe('instamart adapter config', () => {
  it('runs against www.swiggy.com, not instamart.in (which is not signed in)', () => {
    expect(instamartAdapter.origin).toBe('https://www.swiggy.com');
    expect(instamartAdapter.tabMatch).toBe('https://www.swiggy.com/*');
  });

  it('has no detail() call — getOrderDetails 404s from www.swiggy.com', () => {
    expect(instamartAdapter.detail).toBeUndefined();
    expect(instamartAdapter.needsDetail({ orderId: 'IM1001', placedAt: null, statusRaw: '', raw: {} })).toBe(false);
  });
});

describe('instamart listPage', () => {
  it('starts the first page at Date.now(), not 0', async () => {
    const before = Date.now();
    const pageFetch = async (req: { url: string }): Promise<PageFetchResult> => {
      const fromTime = Number(new URL(req.url).searchParams.get('from_time'));
      expect(fromTime).toBeGreaterThanOrEqual(before);
      return { status: 200, body: fixture('list-page1.json') };
    };
    const ctx = makeCtx({});
    ctx.pageFetch = pageFetch;
    await instamartAdapter.listPage(ctx, null);
  });

  it('derives the next cursor from min(created_at) + 1 and records the boundary ids', async () => {
    const ctx = makeCtx({ 'from_time=0': fixture('list-page1.json') });
    const { stubs, next } = await instamartAdapter.listPage(ctx, { fromTime: 0, boundaryIds: [] });
    expect(stubs.map((s) => s.orderId)).toEqual(['IM1001', 'IM1000']);
    expect(next).toEqual({ fromTime: 1764900000001, boundaryIds: ['IM1000'] });
  });

  it('dedupes an order that reappears at the next page boundary', async () => {
    const ctx = makeCtx({ 'from_time=1764900000001': fixture('list-page2-with-duplicate.json') });
    const { stubs, next } = await instamartAdapter.listPage(ctx, {
      fromTime: 1764900000001,
      boundaryIds: ['IM1000'],
    });
    expect(stubs.map((s) => s.orderId)).toEqual(['IM0999']);
    expect(next).toEqual({ fromTime: 1764800000001, boundaryIds: ['IM0999'] });
  });

  it('returns next: null once every remaining order is deduped away', async () => {
    const ctx = makeCtx({ 'from_time=999': fixture('list-page2-with-duplicate.json') });
    const { next } = await instamartAdapter.listPage(ctx, {
      fromTime: 999,
      boundaryIds: ['IM1000', 'IM0999'],
    });
    expect(next).toBeNull();
  });
});

describe('instamart normalize', () => {
  function rawFor(orderId: string): RawOrder {
    const orders = JSON.parse(fixture('list-page1.json')).data.orders;
    const stub = orders.find((o: { order_id: string }) => o.order_id === orderId);
    return {
      platform: 'instamart',
      orderId,
      placedAt: null,
      status: stub.history_status,
      list: stub,
      detail: null,
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }

  it('reads items out of the JSON-string metadata, dropping address/phone/name but keeping the annotation', () => {
    const { order, items } = instamartAdapter.normalize(rawFor('IM1001'))!;
    expect(items).toHaveLength(2);
    expect(items[0].name).toBe('Toor Dal 1kg');
    expect(items[0].sku).toBe('IT100');
    expect(items[0].quantity).toBe(2);
    expect(items[0].line_total).toBe(180);
    expect(order.address_label).toBe('Home');
    expect(JSON.stringify(order)).not.toMatch(/9999999999|Test User|Fake St/);
  });

  it('computes paid from order_data_v2.total units + nanos/1e9, equal to the Grand Total bill line', () => {
    const { order } = instamartAdapter.normalize(rawFor('IM1001'))!;
    expect(order.total_paid).toBe(261.5);
  });

  it('parses the billView lines (sum across all jobs) via the shared bill-line parser, skipping Grand Total', () => {
    const { order } = instamartAdapter.normalize(rawFor('IM1001'))!;
    expect(order.item_total).toBe(240);
    expect(order.delivery_fee).toBe(20);
    expect(order.handling_fee).toBe(5);
    expect(order.surge_fee).toBe(11.5); // "Late Night Fee"(8.5) + "Demand Surge Fee"(3)
    expect(order.discount).toBe(15); // "CouponLess offer"(10) + "Coupon Discount "(5)
    expect(order.bill_reconciled).toBe(true);
  });

  it('never treats "Grand Total" as another fee or a discount', () => {
    const { order } = instamartAdapter.normalize(rawFor('IM1001'))!;
    // 261.50 would corrupt other_fees/taxes if Grand Total weren't skipped
    expect(order.other_fees).toBeNull();
    expect(order.taxes).toBeNull();
  });

  it('prefers top-level billView but falls back to the old bill.billView nesting', () => {
    function rawWithMetadata(metadataJson: string): RawOrder {
      return {
        platform: 'instamart',
        orderId: 'IM9000',
        placedAt: null,
        status: 'DELIVERED',
        list: {
          order_id: 'IM9000',
          created_at: 1765100000000,
          history_status: 'DELIVERED',
          order_data_v2: { total: { units: '50', nanos: 0 } },
          order_data: { orders: [{ order_jobs: [{ metadata: metadataJson }] }] },
        },
        detail: null,
        fetchedAt: new Date().toISOString(),
        lastSeenRunId: 'run-1',
      };
    }

    const topLevel = rawWithMetadata(
      '{"bill":{"billedItems":[]},"billView":[{"text":{"text":"Item Bill"},"amount":{"text":"₹50.00"}}]}',
    );
    expect(instamartAdapter.normalize(topLevel)!.order.item_total).toBe(50);

    const oldNesting = rawWithMetadata(
      '{"bill":{"billedItems":[],"billView":[{"text":{"text":"Item Bill"},"amount":{"text":"₹50.00"}}]}}',
    );
    expect(instamartAdapter.normalize(oldNesting)!.order.item_total).toBe(50);
  });

  it('maps DELIVERED and CANCELLED statuses', () => {
    expect(instamartAdapter.normalize(rawFor('IM1001'))!.order.status).toBe('delivered');
    expect(instamartAdapter.normalize(rawFor('IM1000'))!.order.status).toBe('cancelled');
  });
});

describe('isInstamartRefusal', () => {
  it('flags a non-zero statusCode as a refusal', () => {
    expect(isInstamartRefusal(JSON.parse(fixture('refusal.json')))).toBe(true);
  });

  it('does not flag statusCode 0 as a refusal', () => {
    expect(isInstamartRefusal(JSON.parse(fixture('list-page1.json')))).toBe(false);
  });
});
