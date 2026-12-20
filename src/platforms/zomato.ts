import { parseZomatoDate } from '../lib/datetime';
import { computeBillReconciled } from '../lib/reconcile';
import type { Adapter, AdapterContext, Item, ListPageResult, Order, RawOrder, Stub } from '../lib/types';

const PARSER_VERSION = 2;

interface ZomatoBillLine {
  itemName: string;
  totalCost: number;
  displayCost?: string;
}

interface ZomatoDish {
  itemName: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  tagSlugs?: string[];
}

interface ZomatoOrderStub {
  orderId?: string;
  hashId: string;
  orderStatus?: string;
  statusText?: string;
}

interface ZomatoListResponse {
  entities?: { ORDER?: Record<string, ZomatoOrderStub> };
  sections?: { SECTION_USER_ORDER_HISTORY?: { totalPages?: number } };
  message?: string;
}

interface ZomatoOrderItems {
  dish?: ZomatoDish[];
  charge?: ZomatoBillLine[];
  tax?: ZomatoBillLine[];
  platform_charge?: ZomatoBillLine[];
  gold_subscription_charge?: ZomatoBillLine[];
  savings?: ZomatoBillLine[];
  voucher_discount?: ZomatoBillLine[];
  // Plus any other "*_discount" key (salt_discount, timed_offer_discount, …):
  // indexed dynamically in normalize(), not listed here.
}

interface ZomatoDetailResponse {
  details?: {
    order?: {
      totalCost?: number;
      items?: ZomatoOrderItems;
    };
    orderDate?: string;
    currentStatus?: string;
    paymentMethod?: string;
    resInfo?: { name?: string };
  };
  message?: string;
}

const CHARGE_FEE_PATTERNS: Array<[RegExp, 'delivery_fee' | 'packing_fee']> = [
  [/deliver/i, 'delivery_fee'],
  [/packag/i, 'packing_fee'],
];

/** Zomato's displayCost is the human string ("₹30", "FREE"); totalCost is the raw number. */
function money(line: ZomatoBillLine): number {
  if (line.displayCost !== undefined) {
    const trimmed = line.displayCost.trim();
    if (/^free$/i.test(trimmed)) return 0;
    const parsed = Number(trimmed.replace(/[₹,]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return line.totalCost;
}

function mapStatus(raw: string | undefined): Order['status'] {
  const s = (raw ?? '').toUpperCase();
  if (s.includes('PAYMENT_INCOMPLETE')) return 'failed';
  if (s.includes('REJECTED')) return 'cancelled';
  if (s.includes('DELIVERED')) return 'delivered';
  if (s.includes('CANCEL')) return 'cancelled';
  if (s.includes('FAIL')) return 'failed';
  if (s.includes('PROGRESS') || s.includes('PLACED') || s.includes('PREPAR')) return 'in_progress';
  return 'other';
}

function mapDiet(tagSlugs: string[] | undefined): Item['diet'] {
  const tags = tagSlugs ?? [];
  if (tags.includes('non-veg')) return 'non-veg';
  if (tags.includes('egg')) return 'egg';
  if (tags.includes('veg')) return 'veg';
  return null;
}

export function isZomatoRefusal(json: unknown): boolean {
  const j = json as ZomatoListResponse | ZomatoDetailResponse | null;
  if (!j || typeof j !== 'object') return true;
  if ('message' in j && typeof j.message === 'string' && /login|sign.?in|unauthoriz/i.test(j.message)) {
    return true;
  }
  return false;
}

export const zomatoAdapter: Adapter = {
  id: 'zomato',
  category: 'food',
  origin: 'https://www.zomato.com',
  tabMatch: 'https://www.zomato.com/*',
  parserVersion: PARSER_VERSION,

  async listPage(ctx: AdapterContext, cursor: unknown): Promise<ListPageResult> {
    const page = (cursor as number | null) ?? 1;
    const csrft = (await ctx.readCookie('csrf')) ?? '';
    const res = await ctx.pageFetch({
      url: `https://www.zomato.com/webroutes/user/orders?page=${page}`,
      headers: { 'x-zomato-csrft': csrft },
    });
    const json = JSON.parse(res.body) as ZomatoListResponse;
    const orders = json.entities?.ORDER ?? {};
    const stubs: Stub[] = Object.entries(orders).map(([mapKey, o]) => ({
      orderId: String(o.orderId ?? mapKey),
      placedAt: null,
      statusRaw: o.statusText ?? o.orderStatus ?? '',
      raw: o,
    }));
    const totalPages = json.sections?.SECTION_USER_ORDER_HISTORY?.totalPages ?? page;
    const next = page < totalPages ? page + 1 : null;
    return { stubs, next };
  },

  needsDetail(_stub: Stub, stored?: RawOrder): boolean {
    return !stored?.detail;
  },

  async detail(ctx: AdapterContext, stub: Stub): Promise<unknown> {
    const hashId = (stub.raw as ZomatoOrderStub).hashId;
    const csrft = (await ctx.readCookie('csrf')) ?? '';
    const res = await ctx.pageFetch({
      url: `https://www.zomato.com/webroutes/order/details?hashId=${encodeURIComponent(hashId)}`,
      headers: { 'x-zomato-csrft': csrft },
    });
    return JSON.parse(res.body);
  },

  normalize(raw: RawOrder): { order: Order; items: Item[] } | null {
    const detail = raw.detail as ZomatoDetailResponse | null;
    if (!detail?.details) return null;

    const placedAt = detail.details.orderDate ? parseZomatoDate(detail.details.orderDate) : null;
    if (!placedAt) return null;

    const billItems = detail.details.order?.items ?? {};
    const dishes = billItems.dish ?? [];
    const items: Item[] = dishes.map((d, i) => ({
      platform: 'zomato',
      order_id: raw.orderId,
      line_no: i + 1,
      name: d.itemName,
      sku: null,
      pack_label: null,
      quantity: d.quantity,
      unit_price: d.unitCost,
      line_total: d.totalCost,
      mrp: null,
      diet: mapDiet(d.tagSlugs),
      tags: (d.tagSlugs ?? []).filter((t) => t.startsWith('dt-')).join('|'),
      category: null,
    }));

    const itemTotal = dishes.reduce((sum, d) => sum + d.totalCost, 0);

    // delivery_fee / packing_fee come off the generic `charge` lines; anything
    // else there (and gold_subscription_charge) falls through to other_fees.
    let deliveryFee: number | null = null;
    let packingFee: number | null = null;
    let otherFees = 0;
    let sawOtherFee = false;
    for (const charge of billItems.charge ?? []) {
      const match = CHARGE_FEE_PATTERNS.find(([pattern]) => pattern.test(charge.itemName));
      if (match?.[1] === 'delivery_fee') {
        deliveryFee = (deliveryFee ?? 0) + money(charge);
      } else if (match?.[1] === 'packing_fee') {
        packingFee = (packingFee ?? 0) + money(charge);
      } else {
        otherFees += money(charge);
        sawOtherFee = true;
      }
    }
    for (const line of billItems.gold_subscription_charge ?? []) {
      otherFees += money(line);
      sawOtherFee = true;
    }

    // Taxes (displayCost includes GST on the platform fee; totalCost does not)
    // and the platform fee itself are dedicated arrays, not `charge` lines.
    const taxLines = billItems.tax ?? [];
    const taxes = taxLines.length > 0 ? taxLines.reduce((sum, t) => sum + money(t), 0) : null;
    const platformChargeLines = billItems.platform_charge ?? [];
    const platformFee =
      platformChargeLines.length > 0 ? platformChargeLines.reduce((sum, p) => sum + money(p), 0) : null;

    // Every "*_discount" key is real money saved; "savings" is a summary line, not a bill line.
    const itemsRecord = billItems as unknown as Record<string, ZomatoBillLine[] | undefined>;
    let discount = 0;
    let sawDiscount = false;
    for (const key of Object.keys(itemsRecord)) {
      if (!key.endsWith('_discount')) continue;
      for (const line of itemsRecord[key] ?? []) {
        discount += Math.abs(line.totalCost);
        sawDiscount = true;
      }
    }
    const couponMatch = (billItems.voucher_discount ?? [])
      .map((e) => /\(([^)]+)\)/.exec(e.itemName))
      .find((m): m is RegExpExecArray => m !== null);

    const order: Order = {
      platform: 'zomato',
      category: 'food',
      order_id: raw.orderId,
      placed_at: placedAt,
      status: mapStatus(detail.details.currentStatus),
      status_raw: detail.details.currentStatus ?? raw.status,
      merchant: detail.details.resInfo?.name ?? 'Zomato',
      item_total: itemTotal,
      discount: sawDiscount ? discount : null,
      coupon_code: couponMatch?.[1] ?? null,
      delivery_fee: deliveryFee,
      packing_fee: packingFee,
      platform_fee: platformFee,
      handling_fee: null,
      small_cart_fee: null,
      surge_fee: null,
      taxes,
      tip: null,
      donation: null,
      other_fees: sawOtherFee ? otherFees : null,
      total_paid: detail.details.order?.totalCost ?? 0,
      payment_method: detail.details.paymentMethod ?? null,
      n_lines: dishes.length,
      n_units: dishes.reduce((sum, d) => sum + d.quantity, 0),
      address_label: null,
      bill_reconciled: false,
      parser_version: PARSER_VERSION,
    };
    order.bill_reconciled = computeBillReconciled(order);

    return { order, items };
  },
};
