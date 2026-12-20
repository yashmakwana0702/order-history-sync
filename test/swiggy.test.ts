import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSwiggyRefusal, swiggyAdapter } from '../src/platforms/swiggy';
import type { AdapterContext, PageFetchResult, RawOrder } from '../src/lib/types';

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'swiggy', name), 'utf-8');
}

function makeCtx(body: string): AdapterContext {
  return {
    pageFetch: async (): Promise<PageFetchResult> => ({ status: 200, body }),
    readCookie: async () => null,
    readLocalStorage: async () => null,
    reloadTab: async () => {},
    headers: {},
    sleep: async () => {},
    log: () => {},
  };
}

describe('swiggy listPage', () => {
  it('cursors by the last order_id on the page', async () => {
    const ctx = makeCtx(fixture('list-page1.json'));
    const { stubs, next } = await swiggyAdapter.listPage(ctx, null);
    expect(stubs.map((s) => s.orderId)).toEqual(['S2001', 'S2000']);
    expect(next).toBe('S2000');
  });

  it('stops paging on an empty page', async () => {
    const ctx = makeCtx(fixture('list-empty.json'));
    const { stubs, next } = await swiggyAdapter.listPage(ctx, 'S2000');
    expect(stubs).toHaveLength(0);
    expect(next).toBeNull();
  });

  it('never calls detail() — swiggy adapter has no detail call', () => {
    expect(swiggyAdapter.detail).toBeUndefined();
    expect(swiggyAdapter.needsDetail({ orderId: 'S2001', placedAt: null, statusRaw: '', raw: {} })).toBe(false);
  });
});

describe('swiggy normalize', () => {
  function rawFor(index: number): RawOrder {
    const orders = JSON.parse(fixture('list-page1.json')).data.orders;
    const stub = orders[index];
    return {
      platform: 'swiggy',
      orderId: stub.order_id,
      placedAt: null,
      status: stub.order_status,
      list: stub,
      detail: null,
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }

  it('derives fees from structured list fields, computing tip as the difference', () => {
    const result = swiggyAdapter.normalize(rawFor(0));
    expect(result).not.toBeNull();
    const { order, items } = result!;
    expect(order.delivery_fee).toBe(40);
    expect(order.packing_fee).toBe(10);
    expect(order.platform_fee).toBe(5);
    expect(order.tip).toBe(20);
    expect(order.total_paid).toBe(394);
    expect(order.bill_reconciled).toBe(true);
    expect(order.status).toBe('delivered');
    expect(order.coupon_code).toBe('FLAT50');
    expect(items).toHaveLength(2);
  });

  it('computes taxes from order_restaurant_bill and convenience_fees_with_tax, not the single total_tax field', () => {
    // (order_restaurant_bill(378) - item_total(350) - packing(10)) + (conv_with_tax(6) - conv(5)) = 18 + 1 = 19
    const { order } = swiggyAdapter.normalize(rawFor(0))!;
    expect(order.taxes).toBe(19);
  });

  it('falls back to total_tax_including_platform_fee when order_restaurant_bill is missing', () => {
    const raw = rawFor(0);
    delete (raw.list as Record<string, unknown>).order_restaurant_bill;
    const { order } = swiggyAdapter.normalize(raw)!;
    expect(order.taxes).toBe(20);
  });

  it('has a null tip, not zero, when the list omits order_total_with_tip', () => {
    const result = swiggyAdapter.normalize(rawFor(1));
    expect(result!.order.tip).toBeNull();
    expect(result!.order.status).toBe('cancelled');
    expect(result!.order.taxes).toBe(10);
    expect(result!.order.bill_reconciled).toBe(true);
  });

  it('coerces string-encoded numeric fields (fees, totals, quantity, final_price)', () => {
    const { order, items } = swiggyAdapter.normalize(rawFor(0))!;
    expect(order.item_total).toBe(350);
    expect(typeof order.item_total).toBe('number');
    expect(items[0].quantity).toBe(1);
    expect(items[0].line_total).toBe(250);
    expect(items[0].unit_price).toBe(250);
  });

  it('maps is_veg "1" to veg and "0" to non-veg', () => {
    const { items } = swiggyAdapter.normalize(rawFor(0))!;
    expect(items[0].diet).toBe('veg');
    const { items: cancelledItems } = swiggyAdapter.normalize(rawFor(1))!;
    expect(cancelledItems[0].diet).toBe('non-veg');
  });
});

describe('isSwiggyRefusal', () => {
  it('flags a non-zero statusCode as a refusal', () => {
    expect(isSwiggyRefusal(JSON.parse(fixture('refusal.json')))).toBe(true);
  });

  it('does not flag statusCode 0 as a refusal', () => {
    expect(isSwiggyRefusal(JSON.parse(fixture('list-page1.json')))).toBe(false);
  });
});
