import { describe, expect, it } from 'vitest';
import { ordersToCsv } from '../src/lib/export';
import { buildItemsByOrderKey, defaultFilters, filterOrders } from '../src/lib/filters';
import { computeKpis } from '../src/lib/kpis';
import { dummyItems, dummyOrders } from './fixtures/dashboard/dummy-orders';

/** Minimal RFC 4180 reader sufficient for this module's own numeric-only columns. */
function parseCsv(csv: string): Array<Record<string, string>> {
  const withoutBom = csv.replace(/^﻿/, '');
  const [headerLine, ...rows] = withoutBom.trim().split('\r\n');
  const headers = headerLine.split(',');
  return rows.map((row) => {
    const cells = row.split(',');
    return Object.fromEntries(headers.map((h, i) => [h, cells[i]]));
  });
}

function sumColumn(rows: Array<Record<string, string>>, column: string): number {
  return rows.reduce((sum, row) => sum + (row[column] === '' ? 0 : Number(row[column])), 0);
}

function nonNullSum(rows: Array<Record<string, string>>, column: string): number | null {
  const present = rows.filter((row) => row[column] !== '');
  if (present.length === 0) return null;
  return present.reduce((sum, row) => sum + Number(row[column]), 0);
}

describe('computeKpis vs. the exported orders.csv (Phase 4 exit test)', () => {
  it('equals the CSV column sums under the default (delivered-only) filter', () => {
    const itemsByOrderKey = buildItemsByOrderKey(dummyItems);
    const filtered = filterOrders(dummyOrders, itemsByOrderKey, defaultFilters());
    const kpis = computeKpis(filtered);

    const rows = parseCsv(ordersToCsv(filtered));
    expect(rows).toHaveLength(filtered.length);

    expect(kpis.totalPaid).toBe(sumColumn(rows, 'total_paid'));
    expect(kpis.orderCount).toBe(rows.length);
    expect(kpis.totalDiscounts).toBe(nonNullSum(rows, 'discount'));
    expect(kpis.totalTips).toBe(nonNullSum(rows, 'tip'));

    const feeColumns = ['delivery_fee', 'platform_fee', 'handling_fee', 'packing_fee', 'small_cart_fee', 'surge_fee', 'other_fees'];
    const expectedFees = feeColumns.reduce((sum, col) => sum + sumColumn(rows, col), 0);
    expect(kpis.totalFees).toBe(expectedFees);
  });

  it('equals the CSV column sums under an "all statuses" filter too', () => {
    const itemsByOrderKey = buildItemsByOrderKey(dummyItems);
    const filtered = filterOrders(dummyOrders, itemsByOrderKey, { ...defaultFilters(), statuses: null });
    const kpis = computeKpis(filtered);

    const rows = parseCsv(ordersToCsv(filtered));
    expect(kpis.totalPaid).toBe(sumColumn(rows, 'total_paid'));
    expect(kpis.orderCount).toBe(rows.length);
    expect(kpis.totalDiscounts).toBe(nonNullSum(rows, 'discount'));
  });

  it('shows n/a (null), not zero, when every order has a null discount', () => {
    const onlyNoDiscount = dummyOrders.filter((o) => o.order_id === 'Z2' || o.order_id === 'ZP1');
    const kpis = computeKpis(onlyNoDiscount);
    expect(kpis.totalDiscounts).toBeNull();
  });
});
