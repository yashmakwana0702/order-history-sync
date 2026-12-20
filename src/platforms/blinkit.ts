import { parseBillLines, type BillLine } from '../lib/bill-lines';
import { parseBlinkitPlacedOn } from '../lib/datetime';
import { computeBillReconciled } from '../lib/reconcile';
import type { Adapter, AdapterContext, Item, ListPageResult, Order, RawOrder, Stub } from '../lib/types';

const PARSER_VERSION = 1;

interface BlinkitCursor {
  url: string;
  body: unknown;
}

interface BlinkitSnippet {
  widget_type?: string;
  tracking?: { common_attributes?: { order_id?: string; order_status?: string } };
  [key: string]: unknown;
}

interface BlinkitListResponse {
  response?: {
    snippets?: BlinkitSnippet[];
    pagination?: { next_url?: string };
  };
  postback_params?: unknown;
}

const CART_ID_PATTERN = /cart_id[=:"]+(\d+)/;

function extractCartId(snippet: unknown): string | null {
  const match = CART_ID_PATTERN.exec(JSON.stringify(snippet));
  return match ? match[1] : null;
}

function safeJsonParse(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** auth_key, device_id and access_token come from the page's own localStorage, never hardcoded. */
async function blinkitHeaders(ctx: AdapterContext): Promise<Record<string, string>> {
  const authKey = safeJsonParse(await ctx.readLocalStorage('authKey'));
  const deviceId = safeJsonParse(await ctx.readLocalStorage('deviceId'));
  const auth = safeJsonParse(await ctx.readLocalStorage('auth')) as { accessToken?: string } | null;

  const headers: Record<string, string> = {
    app_client: 'consumer_web',
    'content-type': 'application/json',
  };
  if (authKey !== null && authKey !== undefined) headers.auth_key = String(authKey);
  if (deviceId !== null && deviceId !== undefined) headers.device_id = String(deviceId);
  if (auth?.accessToken) headers.access_token = auth.accessToken;
  return headers;
}

/** Recursively collects every object with `widget_type === type`, anywhere in the SDUI tree. */
function findWidgetsByType(node: unknown, type: string, acc: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(node)) {
    for (const item of node) findWidgetsByType(item, type, acc);
  } else if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (obj.widget_type === type) acc.push(obj);
    for (const key of Object.keys(obj)) findWidgetsByType(obj[key], type, acc);
  }
  return acc;
}

/** The last ₹ amount in a markdown-ish price string; "FREE" (anywhere) -> 0. */
function lastRupeeAmount(text: string): number | null {
  if (/free/i.test(text)) return 0;
  const matches = [...text.matchAll(/₹[\d,]+(?:\.\d+)?/g)];
  if (matches.length === 0) return null;
  return Number(matches[matches.length - 1][0].replace(/[₹,]/g, ''));
}

/** "~~<regular-200|{grey-600|₹1,000}>~~ ₹880" -> mrp 1000 (earlier, struck), line_total 880 (last). */
function parseItemPrice(text: string): { mrp: number | null; lineTotal: number | null } {
  const amounts = [...text.matchAll(/₹[\d,]+(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/[₹,]/g, '')));
  if (amounts.length === 0) return { mrp: null, lineTotal: null };
  return {
    lineTotal: amounts[amounts.length - 1],
    mrp: amounts.length > 1 ? amounts[0] : null,
  };
}

/** "500 g x 2" -> { packLabel: "500 g", quantity: 2 }. */
function parsePackAndQuantity(text: string): { packLabel: string | null; quantity: number } {
  const m = /^(.*)\s+x\s+(\d+)\s*$/i.exec(text.trim());
  if (!m) return { packLabel: text.trim() || null, quantity: 1 };
  return { packLabel: m[1].trim() || null, quantity: Number(m[2]) };
}

function mapStatus(raw: string | undefined): Order['status'] {
  const s = (raw ?? '').toUpperCase();
  if (s.includes('DELIVERED')) return 'delivered';
  if (s.includes('CANCEL')) return 'cancelled';
  if (s.includes('FAIL')) return 'failed';
  if (s.trim() === '') return 'other';
  return 'in_progress';
}

export function isBlinkitRefusal(json: unknown): boolean {
  const j = json as BlinkitListResponse | null;
  if (!j || typeof j !== 'object') return true;
  return !Array.isArray(j.response?.snippets);
}

export const blinkitAdapter: Adapter = {
  id: 'blinkit',
  category: 'grocery',
  origin: 'https://blinkit.com',
  tabMatch: 'https://blinkit.com/*',
  parserVersion: PARSER_VERSION,

  async listPage(ctx: AdapterContext, cursor: unknown): Promise<ListPageResult> {
    const c = cursor as BlinkitCursor | null;
    const url = c?.url ?? 'https://blinkit.com/v1/layout/order_history';
    const body = c ? JSON.stringify(c.body ?? {}) : '{}';
    const headers = await blinkitHeaders(ctx);
    const res = await ctx.pageFetch({ url, method: 'POST', headers, body });
    const json = JSON.parse(res.body) as BlinkitListResponse;

    const snippets = (json.response?.snippets ?? []).filter((s) => s.widget_type === 'order_history_container_vr');
    const stubs: Stub[] = snippets.map((s) => ({
      orderId: s.tracking?.common_attributes?.order_id ?? '',
      placedAt: null, // never on the list; only the detail call's "placed on" text has it
      statusRaw: s.tracking?.common_attributes?.order_status ?? '',
      raw: s,
    }));

    const nextUrl = json.response?.pagination?.next_url;
    const next: BlinkitCursor | null = nextUrl ? { url: nextUrl, body: json.postback_params } : null;
    return { stubs, next };
  },

  needsDetail(_stub: Stub, stored?: RawOrder): boolean {
    return !stored?.detail;
  },

  async detail(ctx: AdapterContext, stub: Stub): Promise<unknown> {
    const cartId = extractCartId(stub.raw) ?? '';
    const headers = await blinkitHeaders(ctx);
    const res = await ctx.pageFetch({
      url: `https://blinkit.com/v1/layout/order_details/${encodeURIComponent(stub.orderId)}?cart_id=${encodeURIComponent(cartId)}`,
      method: 'POST',
      headers,
      body: '{}',
    });
    return JSON.parse(res.body);
  },

  normalize(raw: RawOrder): { order: Order; items: Item[] } | null {
    const detail = raw.detail;
    if (!detail) return null;

    const placedAt = parseBlinkitPlacedOn(JSON.stringify(detail));
    if (!placedAt) return null;

    const itemWidgets = findWidgetsByType(detail, 'z_v3_image_text_snippet_type_30');
    const items: Item[] = itemWidgets.map((w, i) => {
      const data = w.data as
        | { title?: { text?: string }; subtitle1?: { text?: string }; subtitle3?: { text?: string } }
        | undefined;
      const name = data?.title?.text ?? 'Unknown item';
      const { packLabel, quantity } = parsePackAndQuantity(data?.subtitle1?.text ?? '');
      const { mrp, lineTotal } = parseItemPrice(data?.subtitle3?.text ?? '');
      return {
        platform: 'blinkit',
        order_id: raw.orderId,
        line_no: i + 1,
        name,
        sku: null,
        pack_label: packLabel,
        quantity,
        unit_price: quantity > 0 && lineTotal !== null ? lineTotal / quantity : null,
        line_total: lineTotal,
        mrp,
        diet: null,
        tags: '',
        category: null,
      };
    });

    const billWidgets = findWidgetsByType(detail, 'cart_bill_item');
    const billRows = billWidgets
      .map((w) => {
        const data = w.data as { left_header?: { text?: string }; right_header?: { text?: string } } | undefined;
        const label = data?.left_header?.text;
        const amountText = data?.right_header?.text;
        if (!label || amountText === undefined) return null;
        const amount = lastRupeeAmount(amountText);
        return amount === null ? null : { label, amount };
      })
      .filter((row): row is { label: string; amount: number } => row !== null);

    const billTotalRow = billRows.find((r) => /bill total|grand total/i.test(r.label));
    const mrpRow = billRows.find((r) => /\bmrp\b/i.test(r.label));
    const productDiscountRow = billRows.find((r) => /product discount/i.test(r.label));

    // When an "MRP" line exists, "Item total" is redundant (MRP − Product discount):
    // feed everything else through the shared parser and handle these three specially.
    const excluded = new Set([mrpRow, productDiscountRow].filter((r): r is NonNullable<typeof r> => !!r));
    const rowsForSharedParser = mrpRow
      ? billRows.filter((r) => !excluded.has(r) && !/\bitem total\b/i.test(r.label))
      : billRows;

    const parsed = parseBillLines(
      rowsForSharedParser.map((r): BillLine => ({ label: r.label, amountText: String(r.amount) })),
    );

    const itemTotal = mrpRow ? mrpRow.amount : parsed.item_total;
    const discount = mrpRow
      ? (productDiscountRow ? Math.abs(productDiscountRow.amount) : 0) + (parsed.discount ?? 0)
      : parsed.discount;
    const totalPaid = billTotalRow?.amount ?? itemTotal ?? 0;

    const order: Order = {
      platform: 'blinkit',
      category: 'grocery',
      order_id: raw.orderId,
      placed_at: placedAt,
      status: mapStatus(raw.status),
      status_raw: raw.status,
      merchant: 'Blinkit',
      item_total: itemTotal,
      discount,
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
      total_paid: totalPaid,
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
