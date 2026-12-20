import { parseSwiggyDate } from '../lib/datetime';
import { computeBillReconciled } from '../lib/reconcile';
import type { Adapter, AdapterContext, Item, ListPageResult, Order, RawOrder, Stub } from '../lib/types';

const PARSER_VERSION = 2;

type NumLike = number | string | null | undefined;

interface SwiggyOrderItem {
  name: string;
  quantity: NumLike;
  final_price: NumLike;
  is_veg?: string | number | boolean;
}

interface SwiggyOrderStub {
  order_id: string;
  order_time: string;
  order_status?: string;
  order_delivery_status?: string;
  restaurant_name: string;
  item_total: NumLike;
  order_discount?: NumLike;
  coupon_code?: string | null;
  order_delivery_charge?: NumLike;
  restaurant_packing_charges?: NumLike;
  convenience_fees?: NumLike;
  convenience_fees_with_tax?: NumLike;
  order_restaurant_bill?: NumLike;
  total_tax_including_platform_fee?: NumLike;
  total_tax?: NumLike;
  order_total: NumLike;
  order_total_with_tip?: NumLike;
  payment_method?: string | null;
  order_items?: SwiggyOrderItem[];
}

/** Swiggy sends several numeric fields as strings. Null when missing or unparseable. */
function num(value: NumLike): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value.trim());
  return Number.isFinite(n) ? n : null;
}

function mapDiet(isVeg: SwiggyOrderItem['is_veg']): Item['diet'] {
  if (isVeg === '1' || isVeg === 1 || isVeg === true) return 'veg';
  if (isVeg === '0' || isVeg === 0 || isVeg === false) return 'non-veg';
  return null;
}

/**
 * order_restaurant_bill already includes tax on the food+packing total, and
 * convenience_fees_with_tax already includes tax on the platform fee, so the
 * tax is what each of those adds over its pre-tax counterpart. Falls back to
 * the single total_tax_* field only when order_restaurant_bill is missing.
 */
function computeTaxes(stub: SwiggyOrderStub): number | null {
  const restaurantBill = num(stub.order_restaurant_bill);
  if (restaurantBill === null) {
    return num(stub.total_tax_including_platform_fee) ?? num(stub.total_tax);
  }
  const itemTotal = num(stub.item_total) ?? 0;
  const packingFee = num(stub.restaurant_packing_charges) ?? 0;
  const convenienceFeesWithTax = num(stub.convenience_fees_with_tax) ?? 0;
  const convenienceFees = num(stub.convenience_fees) ?? 0;
  return restaurantBill - itemTotal - packingFee + (convenienceFeesWithTax - convenienceFees);
}

interface SwiggyListResponse {
  statusCode: number;
  statusMessage?: string;
  data?: { orders?: SwiggyOrderStub[] };
}

function mapStatus(orderStatus: string | undefined, deliveryStatus: string | undefined): Order['status'] {
  const s = `${orderStatus ?? ''} ${deliveryStatus ?? ''}`.toLowerCase();
  if (s.includes('cancel')) return 'cancelled';
  if (s.includes('fail')) return 'failed';
  if (s.includes('deliver')) return 'delivered';
  if (s.trim() === '') return 'other';
  return 'in_progress';
}

export function isSwiggyRefusal(json: unknown): boolean {
  const j = json as SwiggyListResponse | null;
  if (!j || typeof j !== 'object' || typeof j.statusCode !== 'number') return true;
  return j.statusCode !== 0;
}

export const swiggyAdapter: Adapter = {
  id: 'swiggy',
  category: 'food',
  origin: 'https://www.swiggy.com',
  tabMatch: 'https://www.swiggy.com/*',
  parserVersion: PARSER_VERSION,

  async listPage(ctx: AdapterContext, cursor: unknown): Promise<ListPageResult> {
    const lastOrderId = cursor as string | null;
    const url = lastOrderId
      ? `https://www.swiggy.com/dapi/order/all?order_id=${encodeURIComponent(lastOrderId)}`
      : 'https://www.swiggy.com/dapi/order/all';
    const res = await ctx.pageFetch({ url });
    const json = JSON.parse(res.body) as SwiggyListResponse;
    const orders = json.data?.orders ?? [];
    const stubs: Stub[] = orders.map((o) => ({
      orderId: o.order_id,
      placedAt: parseSwiggyDate(o.order_time),
      statusRaw: o.order_status ?? o.order_delivery_status ?? '',
      raw: o,
    }));
    const last = orders.at(-1);
    const next = orders.length === 0 || !last ? null : last.order_id;
    return { stubs, next };
  },

  needsDetail(): boolean {
    return false;
  },

  normalize(raw: RawOrder): { order: Order; items: Item[] } | null {
    const stub = raw.list as SwiggyOrderStub;
    const placedAt = parseSwiggyDate(stub.order_time);
    if (!placedAt) return null;

    const lineItems = stub.order_items ?? [];
    const items: Item[] = lineItems.map((it, i) => {
      const quantity = num(it.quantity) ?? 0;
      const lineTotal = num(it.final_price);
      return {
        platform: 'swiggy',
        order_id: raw.orderId,
        line_no: i + 1,
        name: it.name,
        sku: null,
        pack_label: null,
        quantity,
        unit_price: quantity > 0 && lineTotal !== null ? lineTotal / quantity : null,
        line_total: lineTotal,
        mrp: null,
        diet: mapDiet(it.is_veg),
        tags: '',
        category: null,
      };
    });

    const orderTotal = num(stub.order_total) ?? 0;
    const orderTotalWithTip = num(stub.order_total_with_tip) ?? orderTotal;
    const tip = stub.order_total_with_tip !== undefined ? orderTotalWithTip - orderTotal : null;

    const order: Order = {
      platform: 'swiggy',
      category: 'food',
      order_id: raw.orderId,
      placed_at: placedAt,
      status: mapStatus(stub.order_status, stub.order_delivery_status),
      status_raw: stub.order_status ?? stub.order_delivery_status ?? '',
      merchant: stub.restaurant_name,
      item_total: num(stub.item_total),
      discount: num(stub.order_discount),
      coupon_code: stub.coupon_code ?? null,
      delivery_fee: num(stub.order_delivery_charge),
      packing_fee: num(stub.restaurant_packing_charges),
      platform_fee: num(stub.convenience_fees),
      handling_fee: null,
      small_cart_fee: null,
      surge_fee: null,
      taxes: computeTaxes(stub),
      tip,
      donation: null,
      other_fees: null,
      total_paid: orderTotalWithTip,
      payment_method: stub.payment_method ?? null,
      n_lines: lineItems.length,
      n_units: lineItems.reduce((sum, it) => sum + (num(it.quantity) ?? 0), 0),
      address_label: null,
      bill_reconciled: false,
      parser_version: PARSER_VERSION,
    };
    order.bill_reconciled = computeBillReconciled(order);

    return { order, items };
  },
};
