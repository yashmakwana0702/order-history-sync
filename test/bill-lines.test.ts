import { afterEach, describe, expect, it } from 'vitest';
import { onUnmatchedLabels, parseBillLines, parseMoneyText } from '../src/lib/bill-lines';

describe('parseMoneyText', () => {
  it('strips the rupee sign and commas', () => {
    expect(parseMoneyText('₹1,240.50')).toBe(1240.5);
  });

  it('keeps a negative sign', () => {
    expect(parseMoneyText('-₹20.00')).toBe(-20);
  });

  it('returns 0 for unparseable text', () => {
    expect(parseMoneyText('FREE')).toBe(0);
  });
});

describe('parseBillLines', () => {
  it('maps known labels to the matching field', () => {
    const result = parseBillLines([
      { label: 'Item Total', amountText: '₹240.00' },
      { label: 'Delivery Fee', amountText: '₹20.00' },
      { label: 'Handling Charge', amountText: '₹5.00' },
      { label: 'Small Cart Charge', amountText: '₹10.00' },
      { label: 'Platform Fee', amountText: '₹3.00' },
      { label: 'GST', amountText: '₹12.00' },
      { label: 'Rain Fee', amountText: '₹8.00' },
    ]);
    expect(result.item_total).toBe(240);
    expect(result.delivery_fee).toBe(20);
    expect(result.handling_fee).toBe(5);
    expect(result.small_cart_fee).toBe(10);
    expect(result.platform_fee).toBe(3);
    expect(result.taxes).toBe(12);
    expect(result.surge_fee).toBe(8);
    expect(result.unmatchedLabels).toHaveLength(0);
  });

  it('treats a "discount/saving/coupon" label as a discount, taking the absolute value', () => {
    const result = parseBillLines([{ label: 'Coupon Savings', amountText: '-₹15.00' }]);
    expect(result.discount).toBe(15);
    expect(result.other_fees).toBeNull();
  });

  it('treats any negative amount as a discount even without a matching label', () => {
    const result = parseBillLines([{ label: 'Adjustment', amountText: '-₹7.00' }]);
    expect(result.discount).toBe(7);
    expect(result.unmatchedLabels).toHaveLength(0);
  });

  it('routes an unmatched positive label to other_fees and records the label', () => {
    const result = parseBillLines([{ label: 'Mystery Charge', amountText: '₹4.00' }]);
    expect(result.other_fees).toBe(4);
    expect(result.unmatchedLabels).toEqual(['Mystery Charge']);
  });

  it('returns null (never zero) for every field with no matching line', () => {
    const result = parseBillLines([]);
    expect(result.item_total).toBeNull();
    expect(result.delivery_fee).toBeNull();
    expect(result.discount).toBeNull();
    expect(result.other_fees).toBeNull();
  });
});

describe('onUnmatchedLabels', () => {
  afterEach(() => {
    onUnmatchedLabels(null);
  });

  it('reports unmatched labels to the registered listener without changing the return value', () => {
    const seen: string[] = [];
    onUnmatchedLabels((labels) => seen.push(...labels));
    const result = parseBillLines([{ label: 'Mystery Charge', amountText: '₹4.00' }]);
    expect(seen).toEqual(['Mystery Charge']);
    expect(result.other_fees).toBe(4);
  });

  it('stays silent when every line is matched', () => {
    const seen: string[] = [];
    onUnmatchedLabels((labels) => seen.push(...labels));
    parseBillLines([{ label: 'Delivery Fee', amountText: '₹20.00' }]);
    expect(seen).toEqual([]);
  });

  it('stops reporting once the listener is cleared with null', () => {
    const seen: string[] = [];
    onUnmatchedLabels((labels) => seen.push(...labels));
    onUnmatchedLabels(null);
    parseBillLines([{ label: 'Mystery Charge', amountText: '₹4.00' }]);
    expect(seen).toEqual([]);
  });
});
