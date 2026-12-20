import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isZomatoRefusal, zomatoAdapter } from '../src/platforms/zomato';
import type { AdapterContext, PageFetchResult, RawOrder } from '../src/lib/types';

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'zomato', name), 'utf-8');
}

function makeCtx(responses: Record<string, string>): AdapterContext {
  return {
    pageFetch: async (req): Promise<PageFetchResult> => {
      const key = Object.keys(responses).find((k) => req.url.includes(k));
      if (!key) throw new Error(`no fixture mapped for ${req.url}`);
      return { status: 200, body: responses[key] };
    },
    readCookie: async () => 'fake-csrf-token',
    readLocalStorage: async () => null,
    reloadTab: async () => {},
    headers: {},
    sleep: async () => {},
    log: () => {},
  };
}

describe('zomato listPage', () => {
  it('pages by number using totalPages from the response', async () => {
    const ctx = makeCtx({ 'page=1': fixture('list-page1.json') });
    const { stubs, next } = await zomatoAdapter.listPage(ctx, null);
    expect(stubs).toHaveLength(3);
    expect(stubs.map((s) => s.orderId).sort()).toEqual(['123458', 'Z1001', 'Z1002']);
    expect(next).toBe(2);
  });

  it('falls back to the entities.ORDER map key when orderId is missing', async () => {
    const ctx = makeCtx({ 'page=1': fixture('list-page1.json') });
    const { stubs } = await zomatoAdapter.listPage(ctx, null);
    const fallback = stubs.find((s) => s.orderId === '123458');
    expect(fallback).toBeDefined();
    expect(typeof fallback!.orderId).toBe('string');
  });

  it('returns null next when on the last page', async () => {
    const ctx = makeCtx({ 'page=2': fixture('list-page1.json') });
    const { next } = await zomatoAdapter.listPage(ctx, 2);
    expect(next).toBeNull();
  });
});

describe('zomato normalize', () => {
  function rawFor(detailFixture: string): RawOrder {
    return {
      platform: 'zomato',
      orderId: 'Z1001',
      placedAt: null,
      status: 'Delivered',
      list: { orderId: 'Z1001', hashId: 'abc123hash' },
      detail: JSON.parse(fixture(detailFixture)),
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }

  it('maps fees by itemName regex, parses money() from displayCost, and reconciles the bill', () => {
    const result = zomatoAdapter.normalize(rawFor('detail-delivered.json'));
    expect(result).not.toBeNull();
    const { order, items } = result!;
    expect(order.delivery_fee).toBe(0); // displayCost "FREE" overrides totalCost 30
    expect(order.packing_fee).toBe(15); // no displayCost -> falls back to totalCost
    expect(order.platform_fee).toBe(10);
    expect(order.taxes).toBe(18); // displayCost "₹18" overrides totalCost 14
    expect(order.item_total).toBe(400);
    expect(order.total_paid).toBe(388);
    expect(order.coupon_code).toBe('EATSAVE140');
    expect(order.bill_reconciled).toBe(true);
    expect(order.status).toBe('delivered');
    expect(items).toHaveLength(2);
    expect(items[0].diet).toBe('non-veg');
    expect(items[1].diet).toBe('veg');
  });

  it('sums every "*_discount" key but never adds the "savings" summary line', () => {
    const { order } = zomatoAdapter.normalize(rawFor('detail-delivered.json'))!;
    // voucher_discount(40) + salt_discount(10) + timed_offer_discount(5) = 55; "savings"(55) excluded
    expect(order.discount).toBe(55);
  });

  it('maps DELIVERED / REJECTED / PAYMENT_INCOMPLETE status codes', () => {
    expect(zomatoAdapter.normalize(rawFor('detail-delivered.json'))!.order.status).toBe('delivered');
    expect(zomatoAdapter.normalize(rawFor('detail-rejected.json'))!.order.status).toBe('cancelled');
    expect(zomatoAdapter.normalize(rawFor('detail-payment-incomplete.json'))!.order.status).toBe('failed');
  });

  it('never zero-fills a fee that was not present', () => {
    const result = zomatoAdapter.normalize(rawFor('detail-delivered.json'));
    expect(result!.order.handling_fee).toBeNull();
    expect(result!.order.small_cart_fee).toBeNull();
    expect(result!.order.surge_fee).toBeNull();
  });

  it('returns null (not datable) when the detail has no parseable date', () => {
    const result = zomatoAdapter.normalize(rawFor('detail-no-date.json'));
    expect(result).toBeNull();
  });

  it('returns null when there is no detail payload at all', () => {
    const raw = rawFor('detail-delivered.json');
    raw.detail = null;
    expect(zomatoAdapter.normalize(raw)).toBeNull();
  });
});

describe('zomato needsDetail', () => {
  it('needs a detail call when nothing is stored yet', () => {
    expect(zomatoAdapter.needsDetail({ orderId: 'Z1001', placedAt: null, statusRaw: '', raw: {} })).toBe(true);
  });

  it('skips the detail call once a raw detail blob is stored', () => {
    const stored = rawFor_forNeedsDetail();
    expect(zomatoAdapter.needsDetail({ orderId: 'Z1001', placedAt: null, statusRaw: '', raw: {} }, stored)).toBe(false);
  });

  function rawFor_forNeedsDetail(): RawOrder {
    return {
      platform: 'zomato',
      orderId: 'Z1001',
      placedAt: '2026-12-10T20:45:00+05:30',
      status: 'Delivered',
      list: {},
      detail: { some: 'thing' },
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }
});

describe('isZomatoRefusal', () => {
  it('flags a login-required message as a refusal', () => {
    expect(isZomatoRefusal(JSON.parse(fixture('refusal.json')))).toBe(true);
  });

  it('does not flag a normal list response as a refusal', () => {
    expect(isZomatoRefusal(JSON.parse(fixture('list-page1.json')))).toBe(false);
  });
});
