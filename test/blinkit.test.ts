import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classify } from '../src/lib/classify';
import { blinkitAdapter, isBlinkitRefusal } from '../src/platforms/blinkit';
import type { AdapterContext, PageFetchResult, RawOrder } from '../src/lib/types';

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'blinkit', name), 'utf-8');
}

function makeCtx(responses: Record<string, string>, localStorage: Record<string, string> = {}): AdapterContext {
  return {
    pageFetch: async (req): Promise<PageFetchResult> => {
      const key = Object.keys(responses).find((k) => req.url.includes(k));
      if (!key) throw new Error(`no fixture mapped for ${req.url}`);
      return { status: 200, body: responses[key] };
    },
    readCookie: async () => null,
    readLocalStorage: async (key: string) => localStorage[key] ?? null,
    reloadTab: async () => {},
    headers: {},
    sleep: async () => {},
    log: () => {},
  };
}

describe('blinkit headers', () => {
  it('sends auth_key, device_id and access_token read from localStorage', async () => {
    const ctx = makeCtx(
      { order_history: fixture('list-page1.json') },
      {
        authKey: JSON.stringify('key-abc'),
        deviceId: JSON.stringify('device-123'),
        auth: JSON.stringify({ accessToken: 'token-xyz' }),
      },
    );
    let capturedHeaders: Record<string, string> | undefined;
    const originalPageFetch = ctx.pageFetch;
    ctx.pageFetch = async (req) => {
      capturedHeaders = req.headers;
      return originalPageFetch(req);
    };
    await blinkitAdapter.listPage(ctx, null);
    expect(capturedHeaders).toMatchObject({
      auth_key: 'key-abc',
      device_id: 'device-123',
      access_token: 'token-xyz',
      app_client: 'consumer_web',
      'content-type': 'application/json',
    });
  });
});

describe('blinkit listPage', () => {
  it('starts at order_history with an empty body, extracting order_id/status/cart_id', async () => {
    const ctx = makeCtx({ order_history: fixture('list-page1.json') });
    const { stubs, next } = await blinkitAdapter.listPage(ctx, null);
    expect(stubs.map((s) => s.orderId)).toEqual(['BLK1001', 'BLK1000']);
    expect(stubs.map((s) => s.statusRaw)).toEqual(['DELIVERED', 'CANCELLED']);
    expect(next).toEqual({
      url: 'https://blinkit.com/v1/layout/order_history?page=2',
      body: { page: 2, token: 'abc123' },
    });
  });

  it('POSTs postback_params as the body to next_url on the following page', async () => {
    const ctx = makeCtx({ 'order_history?page=2': fixture('list-page2.json') });
    let capturedBody: string | undefined;
    const originalPageFetch = ctx.pageFetch;
    ctx.pageFetch = async (req) => {
      capturedBody = req.body;
      return originalPageFetch(req);
    };
    const { stubs, next } = await blinkitAdapter.listPage(ctx, {
      url: 'https://blinkit.com/v1/layout/order_history?page=2',
      body: { page: 2, token: 'abc123' },
    });
    expect(JSON.parse(capturedBody!)).toEqual({ page: 2, token: 'abc123' });
    expect(stubs.map((s) => s.orderId)).toEqual(['BLK0999']);
    expect(next).toBeNull(); // no next_url on the last page
  });
});

describe('blinkit detail', () => {
  it('extracts cart_id from the deeplink inside the stub and posts order_details', async () => {
    const ctx = makeCtx({ order_history: fixture('list-page1.json'), order_details: fixture('detail-without-mrp.json') });
    const { stubs } = await blinkitAdapter.listPage(ctx, null);
    let capturedUrl: string | undefined;
    const originalPageFetch = ctx.pageFetch;
    ctx.pageFetch = async (req) => {
      capturedUrl = req.url;
      return originalPageFetch(req);
    };
    await blinkitAdapter.detail!(ctx, stubs[0]);
    expect(capturedUrl).toBe('https://blinkit.com/v1/layout/order_details/BLK1001?cart_id=555111');
  });
});

describe('blinkit normalize', () => {
  function rawFor(orderId: string, statusRaw: string, detailFixture: string): RawOrder {
    return {
      platform: 'blinkit',
      orderId,
      placedAt: null,
      status: statusRaw,
      list: { tracking: { common_attributes: { order_id: orderId, order_status: statusRaw } } },
      detail: JSON.parse(fixture(detailFixture)),
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }

  it('parses "placed on" from any detail snippet text into an IST ISO date', () => {
    const { order } = blinkitAdapter.normalize(rawFor('BLK1001', 'DELIVERED', 'detail-with-mrp.json'))!;
    expect(order.placed_at).toBe('2026-09-13T21:58:00+05:30');
  });

  it('returns null (not datable) when no "placed on" text exists', () => {
    expect(blinkitAdapter.normalize(rawFor('BLK0000', 'DELIVERED', 'detail-no-date.json'))).toBeNull();
  });

  it('parses struck-MRP item markup: last ₹ amount is line_total, earlier struck amount is mrp', () => {
    const { items } = blinkitAdapter.normalize(rawFor('BLK1001', 'DELIVERED', 'detail-with-mrp.json'))!;
    const butter = items.find((i) => i.name === 'Amul Butter 500g')!;
    expect(butter.pack_label).toBe('500 g');
    expect(butter.quantity).toBe(2);
    expect(butter.mrp).toBe(1000);
    expect(butter.line_total).toBe(880);
    expect(butter.unit_price).toBe(440);

    const salt = items.find((i) => i.name === 'Tata Salt 1kg')!;
    expect(salt.mrp).toBeNull(); // no strike-through -> no mrp
    expect(salt.line_total).toBe(25);
  });

  it('when an MRP bill line exists, uses it for item_total and skips the redundant Item total line', () => {
    const { order } = blinkitAdapter.normalize(rawFor('BLK1001', 'DELIVERED', 'detail-with-mrp.json'))!;
    // item_total must be MRP (1000), never Item total (905) -- that would double-count the discount
    expect(order.item_total).toBe(1000);
    expect(order.discount).toBe(95); // Product discount
    expect(order.handling_fee).toBe(15);
    expect(order.delivery_fee).toBe(0); // "~~₹30~~ FREE" -> 0, not the struck ₹30
    expect(order.total_paid).toBe(920); // Bill total
    expect(order.bill_reconciled).toBe(true);
  });

  it('without an MRP line, item_total comes from the plain "Item total" row', () => {
    const { order } = blinkitAdapter.normalize(rawFor('BLK1000', 'CANCELLED', 'detail-without-mrp.json'))!;
    expect(order.item_total).toBe(500);
    expect(order.handling_fee).toBe(10);
    expect(order.delivery_fee).toBe(20);
    expect(order.total_paid).toBe(530); // Bill total
    expect(order.bill_reconciled).toBe(true);
    expect(order.status).toBe('cancelled');
  });

  it('never treats "Bill total" as another fee', () => {
    const { order } = blinkitAdapter.normalize(rawFor('BLK1000', 'CANCELLED', 'detail-without-mrp.json'))!;
    expect(order.other_fees).toBeNull();
  });

  it('maps DELIVERED/CANCEL*/FAIL* statuses', () => {
    expect(blinkitAdapter.normalize(rawFor('BLK1001', 'DELIVERED', 'detail-with-mrp.json'))!.order.status).toBe(
      'delivered',
    );
    expect(blinkitAdapter.normalize(rawFor('BLK1000', 'CANCELLED', 'detail-without-mrp.json'))!.order.status).toBe(
      'cancelled',
    );
    expect(blinkitAdapter.normalize(rawFor('BLK1000', 'FAILED', 'detail-without-mrp.json'))!.order.status).toBe(
      'failed',
    );
  });

  it('returns null when there is no detail payload at all', () => {
    const raw = rawFor('BLK1001', 'DELIVERED', 'detail-with-mrp.json');
    raw.detail = null;
    expect(blinkitAdapter.normalize(raw)).toBeNull();
  });
});

describe('isBlinkitRefusal / classify', () => {
  it('flags a JSON body without response.snippets as a refusal', () => {
    expect(isBlinkitRefusal(JSON.parse(fixture('refusal.json')))).toBe(true);
  });

  it('does not flag a normal list response as a refusal', () => {
    expect(isBlinkitRefusal(JSON.parse(fixture('list-page1.json')))).toBe(false);
  });

  it('classifies a Cloudflare HTML challenge page as unreachable, never unauthorized', () => {
    const html = '<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing blinkit.com</body></html>';
    const result = classify({ status: 200, body: html }, isBlinkitRefusal);
    expect(result.class).toBe('unreachable');
  });
});
