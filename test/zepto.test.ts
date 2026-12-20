import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PlatformCallError } from '../src/lib/errors';
import { isZeptoRefusal, zeptoAdapter } from '../src/platforms/zepto';
import type { AdapterContext, PageFetchResult, RawOrder } from '../src/lib/types';

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', 'zepto', name), 'utf-8');
}

function makeCtx(overrides: Partial<AdapterContext> = {}): AdapterContext {
  return {
    pageFetch: async (): Promise<PageFetchResult> => ({ status: 200, body: '{}' }),
    readCookie: async () => null,
    readLocalStorage: async () => null,
    reloadTab: async () => {},
    headers: { app_version: '1.0.0', appversion: '1.0.0' },
    sleep: async () => {},
    log: () => {},
    ...overrides,
  };
}

describe('zepto adapter config', () => {
  it('declares captureHeaders for the bff-gateway origin', () => {
    expect(zeptoAdapter.captureHeaders).toEqual({
      urlPrefix: 'https://bff-gateway.zepto.com/',
      names: ['app_version', 'appversion'],
    });
  });
});

describe('zepto listPage', () => {
  it('pages by page_number until endOfList, converting placedTime to IST', async () => {
    const ctx = makeCtx({ pageFetch: async () => ({ status: 200, body: fixture('list-page1.json') }) });
    const { stubs, next } = await zeptoAdapter.listPage(ctx, null);
    expect(stubs.map((s) => s.orderId)).toEqual(['Z1001', 'Z1000']);
    expect(stubs[0].placedAt).toBe('2026-12-10T20:30:00+05:30');
    expect(next).toBeNull(); // endOfList: true
  });

  it('sends auth_from_cookie and the captured app_version headers', async () => {
    const pageFetch = vi.fn().mockResolvedValue({ status: 200, body: fixture('list-page1.json') });
    const ctx = makeCtx({ pageFetch });
    await zeptoAdapter.listPage(ctx, null);
    const req = pageFetch.mock.calls[0][0];
    expect(req.headers).toMatchObject({ auth_from_cookie: 'true', app_version: '1.0.0', appversion: '1.0.0' });
  });
});

describe('zepto detail', () => {
  it('pages internally (up to 6 pages), stops at endOfPage, and stores the raw pages verbatim', async () => {
    let call = 0;
    const bodies = [fixture('detail-page1.json'), fixture('detail-page2.json')];
    const pageFetch = vi.fn(async (): Promise<PageFetchResult> => ({ status: 200, body: bodies[call++] }));
    const ctx = makeCtx({ pageFetch });

    const detail = (await zeptoAdapter.detail!(ctx, {
      orderId: 'Z1001',
      placedAt: null,
      statusRaw: '',
      raw: { isArchived: false },
    })) as { pages: unknown[] };

    expect(pageFetch).toHaveBeenCalledTimes(2); // stopped at endOfPage, never reached MAX_DETAIL_PAGES
    expect(detail.pages).toHaveLength(2);
    // Stored verbatim: the exact JSON the server returned, untouched.
    expect(detail.pages[0]).toEqual(JSON.parse(bodies[0]));
    expect(detail.pages[1]).toEqual(JSON.parse(bodies[1]));
  });

  it('sends the paged request body with nextPageParams spread in', async () => {
    let call = 0;
    const bodies = [fixture('detail-page1.json'), fixture('detail-page2.json')];
    const pageFetch = vi.fn(async (_req: Parameters<AdapterContext['pageFetch']>[0]): Promise<PageFetchResult> => ({
      status: 200,
      body: bodies[call++],
    }));
    const ctx = makeCtx({ pageFetch });

    await zeptoAdapter.detail!(ctx, { orderId: 'Z1001', placedAt: null, statusRaw: '', raw: { isArchived: true } });

    const firstBody = JSON.parse(pageFetch.mock.calls[0][0].body!);
    expect(firstBody).toEqual({
      orderId: 'Z1001',
      page_size: 8,
      isArchived: true,
      enforce_platform_type: 'DESKTOP',
    });
    const secondBody = JSON.parse(pageFetch.mock.calls[1][0].body!);
    expect(secondBody).toMatchObject({ orderId: 'Z1001', cursor: 'abc' });
  });

  it("retries once via ctx.reloadTab() on the first unauthorized, per Zepto's token-refresh rule", async () => {
    const reloadTab = vi.fn().mockResolvedValue(undefined);
    let call = 0;
    const pageFetch = vi.fn(async (): Promise<PageFetchResult> => {
      call += 1;
      if (call === 1) throw new PlatformCallError('unauthorized', 'token expired');
      return { status: 200, body: fixture('detail-page2.json') };
    });
    const ctx = makeCtx({ pageFetch, reloadTab });

    const detail = await zeptoAdapter.detail!(ctx, { orderId: 'Z1001', placedAt: null, statusRaw: '', raw: {} });

    expect(reloadTab).toHaveBeenCalledTimes(1);
    expect(pageFetch).toHaveBeenCalledTimes(2);
    expect(detail).toBeDefined();
  });

  it('propagates a second unauthorized (a real sign-out) rather than looping forever', async () => {
    const reloadTab = vi.fn().mockResolvedValue(undefined);
    const pageFetch = vi.fn(async (): Promise<PageFetchResult> => {
      throw new PlatformCallError('unauthorized', 'still expired');
    });
    const ctx = makeCtx({ pageFetch, reloadTab });

    await expect(
      zeptoAdapter.detail!(ctx, { orderId: 'Z1001', placedAt: null, statusRaw: '', raw: {} }),
    ).rejects.toThrow(PlatformCallError);
    expect(reloadTab).toHaveBeenCalledTimes(1);
    expect(pageFetch).toHaveBeenCalledTimes(2);
  });
});

describe('zepto normalize', () => {
  function rawFor(withDetail: boolean): RawOrder {
    const stub = JSON.parse(fixture('list-page1.json')).orders[0];
    const detail = withDetail
      ? { pages: [JSON.parse(fixture('detail-page1.json')), JSON.parse(fixture('detail-page2.json'))] }
      : null;
    return {
      platform: 'zepto',
      orderId: stub.id,
      placedAt: null,
      status: stub.status,
      list: stub,
      detail,
      fetchedAt: new Date().toISOString(),
      lastSeenRunId: 'run-1',
    };
  }

  it('converts grandTotalAmount from paise to rupees', () => {
    const { order } = zeptoAdapter.normalize(rawFor(false))!;
    expect(order.total_paid).toBe(346);
  });

  it('maps DELIVERED status and ARRIVED to delivered', () => {
    expect(zeptoAdapter.normalize(rawFor(false))!.order.status).toBe('delivered');
    const arrivedRaw = rawFor(false);
    arrivedRaw.status = 'ARRIVED';
    (arrivedRaw.list as { status: string }).status = 'ARRIVED';
    expect(zeptoAdapter.normalize(arrivedRaw)!.order.status).toBe('delivered');
  });

  it('reads items from SHIPMENT_* widgets across every detail page, tagging "Zepto Cafe" as category food', () => {
    const { items } = zeptoAdapter.normalize(rawFor(true))!;
    expect(items).toHaveLength(2);
    const cafeLine = items.find((i) => i.name === 'Cappuccino');
    const groceryLine = items.find((i) => i.name === 'Amul Milk 1L');
    expect(cafeLine!.category).toBe('food');
    expect(groceryLine!.category).toBeNull();
  });

  it('computes mrp and line_total from paise, scaling by quantityFulfilled', () => {
    const { items } = zeptoAdapter.normalize(rawFor(true))!;
    const milk = items.find((i) => i.name === 'Amul Milk 1L')!;
    expect(milk.mrp).toBe(70);
    expect(milk.line_total).toBe(120); // totalFinalSellingPrice 12000 paise / 100
    expect(milk.unit_price).toBe(60); // 120 / fulfilledCount(2)
  });

  it('parses BILL_INFO_WEB via original-then-charged pairs and reconciles to grandTotalAmount/100', () => {
    const { order } = zeptoAdapter.normalize(rawFor(true))!;
    // item_total uses the ORIGINAL amount (460); the original-charged gap (460-346=114) becomes discount
    expect(order.item_total).toBe(460);
    expect(order.discount).toBe(114);
    // Delivery Fee ₹35 waived to FREE: charged (0) is the fee; the waiver is not a fee or a discount
    expect(order.delivery_fee).toBe(0);
    expect(order.other_fees).toBeNull();
    expect(order.total_paid).toBe(346);
    expect(order.bill_reconciled).toBe(true); // verified: 460 - 114 + 0 = 346
  });

  it('skips the "Total Bill" summary row and the empty header row', () => {
    const { order } = zeptoAdapter.normalize(rawFor(true))!;
    // If "Total Bill" (346) leaked into other_fees or taxes, these would be non-null/wrong.
    expect(order.other_fees).toBeNull();
    expect(order.taxes).toBeNull();
  });

  it('never zero-fills a fee before the detail call has landed', () => {
    const { order } = zeptoAdapter.normalize(rawFor(false))!;
    expect(order.delivery_fee).toBeNull();
    expect(order.platform_fee).toBeNull();
  });
});

describe('isZeptoRefusal', () => {
  it('flags a session-expired message as a refusal', () => {
    expect(isZeptoRefusal(JSON.parse(fixture('refusal.json')))).toBe(true);
  });

  it('does not flag a normal list response as a refusal', () => {
    expect(isZeptoRefusal(JSON.parse(fixture('list-page1.json')))).toBe(false);
  });
});
