export interface BillLine {
  label: string;
  /** Single-amount line (Instamart's billView: one text per line). */
  amountText?: string;
  /**
   * Two-amount line (Zepto's BILL_INFO_WEB: original price, then the price
   * actually charged — e.g. "₹35" waived down to "FREE"). When a line has
   * only one amount, pass it as both.
   */
  original?: string;
  charged?: string;
}

export interface ParsedBillLines {
  item_total: number | null;
  delivery_fee: number | null;
  handling_fee: number | null;
  small_cart_fee: number | null;
  surge_fee: number | null;
  platform_fee: number | null;
  taxes: number | null;
  discount: number | null;
  other_fees: number | null;
  /** Labels that matched no known pattern — surfaced in the data health panel. */
  unmatchedLabels: string[];
}

type AccumField = Exclude<keyof ParsedBillLines, 'unmatchedLabels' | 'discount'>;

const GRAND_TOTAL_SKIP = /grand total|total bill|to pay|bill total/i;
const DISCOUNT_PATTERN = /discount|coupon|offer|saving/i;

const PATTERNS: Array<[RegExp, AccumField]> = [
  [/item|sub.?total/i, 'item_total'],
  [/deliver/i, 'delivery_fee'],
  [/handl/i, 'handling_fee'],
  [/small.?cart/i, 'small_cart_fee'],
  [/surge|rain|late.?night/i, 'surge_fee'],
  [/platform/i, 'platform_fee'],
  [/tax|gst/i, 'taxes'],
];

type UnmatchedLabelsListener = (labels: string[]) => void;
let unmatchedLabelsListener: UnmatchedLabelsListener | null = null;

/**
 * Lets the orchestrator collect unmatched labels across a platform's whole
 * history after a sync run, without `src/platforms/*` needing to know this
 * diagnostic channel exists — adapters keep calling parseBillLines() exactly
 * as before. Pass null to stop listening.
 */
export function onUnmatchedLabels(listener: UnmatchedLabelsListener | null): void {
  unmatchedLabelsListener = listener;
}

/** Parses "₹40.00", "-₹20", "FREE", "40" into a plain number. 0 for unparseable text. */
export function parseMoneyText(text: string): number {
  const trimmed = text.trim();
  if (/^free$/i.test(trimmed)) return 0;
  const cleaned = trimmed.replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Shared label-regex parser for the text bill lines that Instamart, Zepto and
 * Blinkit show in place of Zomato/Swiggy's structured fields.
 *
 * Order of precedence per line:
 * 1. A "grand total / total bill / to pay" line is skipped entirely — it's a
 *    summary, already equal to total_paid, never a fee or a discount.
 * 2. A discount-looking label (discount/coupon/offer/saving) is always a
 *    discount, even if it would also match an item/fee pattern below.
 * 3. A pattern match on item_total (or any of the fee fields) consumes the
 *    line: for item_total specifically, the original amount is recorded and
 *    any original-vs-charged gap is folded into the discount (Zepto shows
 *    the item line discounted directly, e.g. "₹460" -> "₹346"); every other
 *    matched field just takes the charged amount — a waived fee ("₹35" ->
 *    "FREE") is money that was never charged, not a fee and not a discount.
 * 4. Anything else: a negative charged amount is still a discount; a
 *    positive one falls through to other_fees, with its label recorded.
 */
export function parseBillLines(lines: BillLine[]): ParsedBillLines {
  const accum: Partial<Record<AccumField, number>> = {};
  let discountSum = 0;
  let sawDiscount = false;
  let otherFees = 0;
  let sawOtherFee = false;
  const unmatchedLabels: string[] = [];

  for (const line of lines) {
    if (GRAND_TOTAL_SKIP.test(line.label)) continue;

    const hasPair = line.original !== undefined || line.charged !== undefined;
    const originalAmt = hasPair ? parseMoneyText(line.original ?? line.charged!) : parseMoneyText(line.amountText ?? '0');
    const chargedAmt = hasPair ? parseMoneyText(line.charged ?? line.original!) : originalAmt;

    if (DISCOUNT_PATTERN.test(line.label)) {
      discountSum += Math.abs(chargedAmt);
      sawDiscount = true;
      continue;
    }

    const match = PATTERNS.find(([pattern]) => pattern.test(line.label));
    if (match) {
      const [, field] = match;
      if (field === 'item_total' && hasPair) {
        accum.item_total = (accum.item_total ?? 0) + originalAmt;
        if (originalAmt !== chargedAmt) {
          discountSum += originalAmt - chargedAmt;
          sawDiscount = true;
        }
      } else {
        accum[field] = (accum[field] ?? 0) + chargedAmt;
      }
    } else if (chargedAmt < 0) {
      discountSum += Math.abs(chargedAmt);
      sawDiscount = true;
    } else {
      otherFees += chargedAmt;
      sawOtherFee = true;
      unmatchedLabels.push(line.label);
    }
  }

  if (unmatchedLabels.length > 0) {
    unmatchedLabelsListener?.(unmatchedLabels);
  }

  return {
    item_total: accum.item_total ?? null,
    delivery_fee: accum.delivery_fee ?? null,
    handling_fee: accum.handling_fee ?? null,
    small_cart_fee: accum.small_cart_fee ?? null,
    surge_fee: accum.surge_fee ?? null,
    platform_fee: accum.platform_fee ?? null,
    taxes: accum.taxes ?? null,
    discount: sawDiscount ? discountSum : null,
    other_fees: sawOtherFee ? otherFees : null,
    unmatchedLabels,
  };
}
