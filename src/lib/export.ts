import { toCsv } from './csv';
import { rawStore } from './db';
import type { Item, Order } from './types';

const ORDER_COLUMNS: Array<keyof Order> = [
  'platform',
  'category',
  'order_id',
  'placed_at',
  'status',
  'status_raw',
  'merchant',
  'item_total',
  'discount',
  'coupon_code',
  'delivery_fee',
  'packing_fee',
  'platform_fee',
  'handling_fee',
  'small_cart_fee',
  'surge_fee',
  'taxes',
  'tip',
  'donation',
  'other_fees',
  'total_paid',
  'payment_method',
  'n_lines',
  'n_units',
  'address_label',
  'bill_reconciled',
  'parser_version',
];

const ITEM_COLUMNS: Array<keyof Item> = [
  'platform',
  'order_id',
  'line_no',
  'name',
  'sku',
  'pack_label',
  'quantity',
  'unit_price',
  'line_total',
  'mrp',
  'diet',
  'tags',
  'category',
];

export function ordersToCsv(orders: Order[]): string {
  return toCsv(ORDER_COLUMNS, orders as unknown as Array<Record<string, unknown>>);
}

export function itemsToCsv(items: Item[]): string {
  return toCsv(ITEM_COLUMNS, items as unknown as Array<Record<string, unknown>>);
}

export function ordersToJson(orders: Order[], items: Item[]): string {
  const itemsByOrder = new Map<string, Item[]>();
  for (const item of items) {
    const key = `${item.platform}:${item.order_id}`;
    const list = itemsByOrder.get(key) ?? [];
    list.push(item);
    itemsByOrder.set(key, list);
  }
  const nested = orders.map((order) => ({
    ...order,
    items: itemsByOrder.get(`${order.platform}:${order.order_id}`) ?? [],
  }));
  return JSON.stringify(
    {
      export_schema_version: 1,
      exported_at: new Date().toISOString(),
      orders: nested,
    },
    null,
    2,
  );
}

/** Behind a second click in the UI: contains addresses/phone numbers from raw payloads. */
export async function debugRawExportJson(): Promise<string> {
  const rawOrders = await rawStore.getAll();
  return JSON.stringify(rawOrders, null, 2);
}

export function downloadFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
