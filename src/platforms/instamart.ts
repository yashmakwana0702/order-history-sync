import { parseBillLines, type BillLine } from '../lib/bill-lines';
import { epochMsToIst } from '../lib/datetime';
import { computeBillReconciled } from '../lib/reconcile';
import type { Adapter, AdapterContext, Item, ListPageResult, Order, RawOrder, Stub } from '../lib/types';

const PARSER_VERSION = 2;

interface InstamartBilledItem {
  item?: { itemId?: string; name?: string };
  storeId?: string;
  quantity?: number;
  bill?: { totalCost?: number };
}

interface InstamartBillViewLine {
  text?: { text?: string };
  amount?: { text?: string };
}

interface InstamartMetadata {
  bill?: { billedItems?: InstamartBilledItem[]; billView?: InstamartBillViewLine[] };
  // Verified live: billView is usually a sibling of `bill`, not nested in it.
  billView?: InstamartBillViewLine[];
  // The real payload also carries the full address/phone/name on this object;
  // only `annotation` ("Home" / "Work") is ever read out of it.
  address?: { annotation?: string };
}

interface InstamartOrderStub {
  order_id: string;
  created_at: number;
  history_status?: string;
  order_data_v2?: { total?: { units?: string | number; nanos?: number } };
  order_data?: { orders?: Array<{ order_jobs?: Array<{ metadata?: string }> }> };
}

interface InstamartListResponse {
  statusCode: number;
  statusMessage?: string;
  data?: { orders?: InstamartOrderStub[] };
}

interface InstamartCursor {
  fromTime: number;
  /** order_ids that shared the previous page's boundary created_at, to skip on re-fetch. */
  boundaryIds: string[];
}

function moneyFromUnitsNanos(total: { units?: string | number; nanos?: number } | undefined): number | null {
  if (!total) return null;
  const units = typeof total.units === 'string' ? Number(total.units) : (total.units ?? 0);
  if (!Number.isFinite(units)) return null;
  return units + (total.nanos ?? 0) / 1e9;
}

function parseMetadata(metadataJson: string | undefined): InstamartMetadata | null {
  if (!metadataJson) return null;
  try {
    return JSON.parse(metadataJson) as InstamartMetadata;
  } catch {
    return null;
  }
}

/** Every order_jobs[].metadata across every order_data.orders[] entry, parsed. */
function allMetadata(stub: InstamartOrderStub): InstamartMetadata[] {
  const jobs = stub.order_data?.orders?.flatMap((o) => o.order_jobs ?? []) ?? [];
  const parsed: InstamartMetadata[] = [];
  for (const job of jobs) {
    const metadata = parseMetadata(job.metadata);
    if (metadata) parsed.push(metadata);
  }
  return parsed;
}

function mapStatus(raw: string | undefined): Order['status'] {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('cancel')) return 'cancelled';
  if (s.includes('fail')) return 'failed';
  if (s.includes('deliver')) return 'delivered';
  if (s.trim() === '') return 'other';
  return 'in_progress';
}

export function isInstamartRefusal(json: unknown): boolean {
  const j = json as InstamartListResponse | null;
  if (!j || typeof j !== 'object' || typeof j.statusCode !== 'number') return true;
  return j.statusCode !== 0;
}

export const instamartAdapter: Adapter = {
  id: 'instamart',
  category: 'grocery',
  // Verified live: instamart.in is not signed in for this user; the same API
  // is served from www.swiggy.com, which is.
  origin: 'https://www.swiggy.com',
  tabMatch: 'https://www.swiggy.com/*',
  parserVersion: PARSER_VERSION,

  async listPage(ctx: AdapterContext, cursor: unknown): Promise<ListPageResult> {
    const c = cursor as InstamartCursor | null;
    const fromTime = c?.fromTime ?? Date.now();
    const res = await ctx.pageFetch({
      url: `https://www.swiggy.com/api/instamart/orders?order_type=DASH&count=20&from_time=${fromTime}`,
    });
    const json = JSON.parse(res.body) as InstamartListResponse;
    const boundaryIds = new Set(c?.boundaryIds ?? []);
    const orders = (json.data?.orders ?? []).filter((o) => !boundaryIds.has(o.order_id));

    if (orders.length === 0) return { stubs: [], next: null };

    const stubs: Stub[] = orders.map((o) => ({
      orderId: o.order_id,
      placedAt: epochMsToIst(o.created_at),
      statusRaw: o.history_status ?? '',
      raw: o,
    }));

    const minCreatedAt = Math.min(...orders.map((o) => o.created_at));
    const next: InstamartCursor = {
      fromTime: minCreatedAt + 1,
      boundaryIds: orders.filter((o) => o.created_at === minCreatedAt).map((o) => o.order_id),
    };
    return { stubs, next };
  },

  // getOrderDetails 404s from www.swiggy.com; everything needed is already on the list.
  needsDetail(): boolean {
    return false;
  },

  normalize(raw: RawOrder): { order: Order; items: Item[] } | null {
    const stub = raw.list as InstamartOrderStub;
    const placedAt = epochMsToIst(stub.created_at);
    if (!placedAt) return null;

    const metadatas = allMetadata(stub);
    const billedItems = metadatas.flatMap((m) => m.bill?.billedItems ?? []);
    const items: Item[] = billedItems.map((b, i) => ({
      platform: 'instamart',
      order_id: raw.orderId,
      line_no: i + 1,
      name: b.item?.name ?? 'Unknown item',
      sku: b.item?.itemId ?? null,
      pack_label: null,
      quantity: b.quantity ?? 1,
      unit_price: null,
      line_total: b.bill?.totalCost ?? null,
      mrp: null,
      diet: null,
      tags: '',
      category: null,
    }));

    // billView lines are summed across every job, not just the first. Verified
    // live as usually a sibling of `bill`; fall back to the nested spot too.
    const billLines: BillLine[] = metadatas
      .flatMap((m) => m.billView ?? m.bill?.billView ?? [])
      .filter((l) => l.text?.text && l.amount?.text)
      .map((l) => ({ label: l.text!.text!, amountText: l.amount!.text! }));
    const parsed = parseBillLines(billLines);

    const itemTotal = parsed.item_total ?? billedItems.reduce((sum, b) => sum + (b.bill?.totalCost ?? 0), 0);
    const paid = moneyFromUnitsNanos(stub.order_data_v2?.total);
    const addressLabel = metadatas.map((m) => m.address?.annotation).find((a): a is string => !!a) ?? null;

    const order: Order = {
      platform: 'instamart',
      category: 'grocery',
      order_id: raw.orderId,
      placed_at: placedAt,
      status: mapStatus(stub.history_status),
      status_raw: stub.history_status ?? raw.status,
      merchant: 'Swiggy Instamart',
      item_total: itemTotal,
      discount: parsed.discount,
      coupon_code: null,
      delivery_fee: parsed.delivery_fee,
      packing_fee: null,
      platform_fee: parsed.platform_fee,
      handling_fee: parsed.handling_fee,
      small_cart_fee: parsed.small_cart_fee,
      surge_fee: parsed.surge_fee,
      taxes: parsed.taxes,
      tip: null,
      donation: null,
      other_fees: parsed.other_fees,
      total_paid: paid ?? itemTotal,
      payment_method: null,
      n_lines: billedItems.length,
      n_units: billedItems.reduce((sum, b) => sum + (b.quantity ?? 0), 0),
      address_label: addressLabel,
      bill_reconciled: false,
      parser_version: PARSER_VERSION,
    };
    order.bill_reconciled = computeBillReconciled(order);

    return { order, items };
  },
};
