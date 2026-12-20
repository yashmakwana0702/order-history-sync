import { parseBillLines, type BillLine } from '../lib/bill-lines';
import { parseIsoToIst } from '../lib/datetime';
import { PlatformCallError } from '../lib/errors';
import { computeBillReconciled } from '../lib/reconcile';
import type {
  Adapter,
  AdapterContext,
  Category,
  Item,
  ListPageResult,
  Order,
  PageFetchRequest,
  PageFetchResult,
  RawOrder,
  Stub,
} from '../lib/types';

const PARSER_VERSION = 2;
const MAX_DETAIL_PAGES = 6;

interface ZeptoOrderStub {
  id: string;
  status: string;
  placedTime: string;
  grandTotalAmount: number; // paise
  isArchived?: boolean;
  productsNamesAndCounts?: Array<{ name: string; count: number }>;
}

interface ZeptoListResponse {
  orders?: ZeptoOrderStub[];
  endOfList?: boolean;
  message?: string;
}

interface ZeptoWidget {
  widgetName?: string;
  data?: unknown;
}

interface ZeptoDetailPage {
  endOfPage?: boolean;
  nextPageParams?: Record<string, unknown>;
  widgets?: ZeptoWidget[];
  message?: string;
}

/** Raw ORDER_DETAILS page responses, stored verbatim; all extraction happens in normalize(). */
interface ZeptoDetail {
  pages: ZeptoDetailPage[];
}

interface ZeptoOrderProduct {
  storeProduct?: {
    product?: { name?: string; brand?: string };
    mrp?: number; // paise
  };
  quantityFulfilled?: number;
  totalFinalSellingPrice?: number; // paise
}

interface ZeptoShipmentData {
  items?: Array<{
    orderProductsV2?: {
      sectionData?: Array<{ orderProducts?: ZeptoOrderProduct[] }>;
    };
  }>;
}

interface ZeptoBillInfoData {
  items?: Array<{
    leftStructureInfos?: Array<{ text?: string }>;
    rightStructureInfos?: Array<{ text?: string }>;
  }>;
}

function zeptoHeaders(ctx: AdapterContext): Record<string, string> {
  return { ...ctx.headers, auth_from_cookie: 'true' };
}

/** Zepto's access token lasts ~1h; an expired one isn't a real sign-out. */
async function fetchWithReauth(ctx: AdapterContext, req: PageFetchRequest): Promise<PageFetchResult> {
  try {
    return await ctx.pageFetch(req);
  } catch (err) {
    if (err instanceof PlatformCallError && err.failureClass === 'unauthorized') {
      await ctx.reloadTab();
      return await ctx.pageFetch(req);
    }
    throw err;
  }
}

function mapStatus(raw: string): Order['status'] {
  const s = raw.toUpperCase();
  if (s === 'ARRIVED' || s === 'DELIVERED') return 'delivered';
  if (s.includes('CANCEL')) return 'cancelled';
  if (s.includes('FAIL')) return 'failed';
  if (s.trim() === '') return 'other';
  return 'in_progress';
}

function lineCategory(brand: string | undefined): Category | null {
  return /zepto\s*caf[eé]/i.test(brand ?? '') ? 'food' : null;
}

export function isZeptoRefusal(json: unknown): boolean {
  const j = json as ZeptoListResponse | ZeptoDetailPage | null;
  if (!j || typeof j !== 'object') return true;
  if ('message' in j && typeof j.message === 'string' && /session|login|auth|expired/i.test(j.message)) {
    return true;
  }
  return false;
}

export const zeptoAdapter: Adapter = {
  id: 'zepto',
  category: 'grocery',
  origin: 'https://www.zepto.com',
  tabMatch: 'https://www.zepto.com/*',
  captureHeaders: { urlPrefix: 'https://bff-gateway.zepto.com/', names: ['app_version', 'appversion'] },
  parserVersion: PARSER_VERSION,

  async listPage(ctx: AdapterContext, cursor: unknown): Promise<ListPageResult> {
    const page = (cursor as number | null) ?? 1;
    const res = await fetchWithReauth(ctx, {
      url: `https://bff-gateway.zepto.com/api/v2/order/?page_number=${page}`,
      headers: zeptoHeaders(ctx),
    });
    const json = JSON.parse(res.body) as ZeptoListResponse;
    const orders = json.orders ?? [];
    const stubs: Stub[] = orders.map((o) => ({
      orderId: o.id,
      placedAt: parseIsoToIst(o.placedTime),
      statusRaw: o.status,
      raw: o,
    }));
    const next = json.endOfList ? null : page + 1;
    return { stubs, next };
  },

  needsDetail(_stub: Stub, stored?: RawOrder): boolean {
    return !stored?.detail;
  },

  async detail(ctx: AdapterContext, stub: Stub): Promise<unknown> {
    const isArchived = (stub.raw as ZeptoOrderStub).isArchived ?? false;
    const pages: ZeptoDetailPage[] = [];
    let pageParams: Record<string, unknown> = {};

    for (let page = 0; page < MAX_DETAIL_PAGES; page++) {
      const res = await fetchWithReauth(ctx, {
        url: 'https://bff-gateway.zepto.com/pfs-postorder/api/v1/get-page/ORDER_DETAILS',
        method: 'POST',
        headers: { ...zeptoHeaders(ctx), 'content-type': 'application/json' },
        body: JSON.stringify({
          orderId: stub.orderId,
          page_size: 8,
          isArchived,
          enforce_platform_type: 'DESKTOP',
          ...pageParams,
        }),
      });
      const json = JSON.parse(res.body) as ZeptoDetailPage;
      pages.push(json);
      if (json.endOfPage || !json.nextPageParams) break;
      pageParams = json.nextPageParams;
    }

    const detail: ZeptoDetail = { pages };
    return detail;
  },

  normalize(raw: RawOrder): { order: Order; items: Item[] } | null {
    const stub = raw.list as ZeptoOrderStub;
    const placedAt = parseIsoToIst(stub.placedTime);
    if (!placedAt) return null;

    const detail = raw.detail as ZeptoDetail | null;
    const widgets = (detail?.pages ?? []).flatMap((p) => p.widgets ?? []);

    const orderProducts = widgets
      .filter((w) => w.widgetName?.startsWith('SHIPMENT_'))
      .flatMap((w) => (w.data as ZeptoShipmentData | undefined)?.items ?? [])
      .flatMap((shipment) => shipment.orderProductsV2?.sectionData ?? [])
      .flatMap((section) => section.orderProducts ?? []);

    const items: Item[] = orderProducts.map((op, i) => {
      const quantity = op.quantityFulfilled ?? 0;
      const lineTotal = op.totalFinalSellingPrice !== undefined ? op.totalFinalSellingPrice / 100 : null;
      return {
        platform: 'zepto',
        order_id: raw.orderId,
        line_no: i + 1,
        name: op.storeProduct?.product?.name ?? 'Unknown item',
        sku: null,
        pack_label: null,
        quantity,
        unit_price: quantity > 0 && lineTotal !== null ? lineTotal / quantity : null,
        line_total: lineTotal,
        mrp: op.storeProduct?.mrp !== undefined ? op.storeProduct.mrp / 100 : null,
        diet: null,
        tags: '',
        category: lineCategory(op.storeProduct?.product?.brand),
      };
    });

    const billWidget = widgets.find((w) => w.widgetName === 'BILL_INFO_WEB');
    const billRows = (billWidget?.data as ZeptoBillInfoData | undefined)?.items ?? [];
    const billLines: BillLine[] = [];
    for (const row of billRows) {
      const label = row.leftStructureInfos?.[0]?.text;
      const amounts = (row.rightStructureInfos ?? []).map((r) => r.text).filter((t): t is string => !!t);
      if (!label || amounts.length === 0) continue; // the empty header row
      billLines.push({ label, original: amounts[0], charged: amounts[amounts.length - 1] });
    }
    const parsed = parseBillLines(billLines);
    const itemTotal = parsed.item_total ?? items.reduce((sum, it) => sum + (it.line_total ?? 0), 0);

    const order: Order = {
      platform: 'zepto',
      category: 'grocery',
      order_id: raw.orderId,
      placed_at: placedAt,
      status: mapStatus(stub.status),
      status_raw: stub.status,
      merchant: 'Zepto',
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
      total_paid: stub.grandTotalAmount / 100,
      payment_method: null,
      n_lines: items.length,
      n_units: items.reduce((sum, it) => sum + it.quantity, 0),
      address_label: null,
      bill_reconciled: false,
      parser_version: PARSER_VERSION,
    };
    order.bill_reconciled = computeBillReconciled(order);

    return { order, items };
  },
};
