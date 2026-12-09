import { applyBasisPoints } from './money';
import type { ProductCategory } from './types';

export interface PricingLineInput {
  productId: string;
  category: ProductCategory | null;
  unitPriceMinor: number;
  quantity: number;
}

export interface PricingCoupon {
  percentageBp: number;
  /** null = applies to every line */
  category: ProductCategory | null;
}

export interface PricedLine extends PricingLineInput {
  discountApplied: boolean;
  lineSubtotalMinor: number;
  lineDiscountMinor: number;
  lineNetMinor: number;
  lineVatMinor: number;
  lineTotalMinor: number;
}

export interface OrderTotals {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  totals: OrderTotals;
}

export function couponAppliesTo(coupon: PricingCoupon, category: ProductCategory | null): boolean {
  return coupon.category === null || coupon.category === category;
}

/**
 * Prices an order (docs/01 §3.7). Rounding is per line, half-up; order totals are the
 * sums of the line values, so lines always add up exactly to what the customer pays.
 * Discount is applied to the net price and VAT is charged on the discounted net.
 */
export function priceOrder(
  lines: readonly PricingLineInput[],
  coupon: PricingCoupon | null,
  vatRateBp: number,
): PricedOrder {
  if (lines.length === 0) throw new RangeError('an order needs at least one line');

  const priced = lines.map((line): PricedLine => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError(`invalid quantity ${line.quantity} for ${line.productId}`);
    }
    const lineSubtotalMinor = line.unitPriceMinor * line.quantity;
    const discountApplied = coupon !== null && couponAppliesTo(coupon, line.category);
    const lineDiscountMinor = discountApplied ? applyBasisPoints(lineSubtotalMinor, coupon.percentageBp) : 0;
    const lineNetMinor = lineSubtotalMinor - lineDiscountMinor;
    const lineVatMinor = applyBasisPoints(lineNetMinor, vatRateBp);
    return {
      ...line,
      discountApplied,
      lineSubtotalMinor,
      lineDiscountMinor,
      lineNetMinor,
      lineVatMinor,
      lineTotalMinor: lineNetMinor + lineVatMinor,
    };
  });

  const totals = priced.reduce<OrderTotals>(
    (acc, l) => ({
      subtotalMinor: acc.subtotalMinor + l.lineSubtotalMinor,
      discountMinor: acc.discountMinor + l.lineDiscountMinor,
      netMinor: acc.netMinor + l.lineNetMinor,
      vatMinor: acc.vatMinor + l.lineVatMinor,
      totalMinor: acc.totalMinor + l.lineTotalMinor,
    }),
    { subtotalMinor: 0, discountMinor: 0, netMinor: 0, vatMinor: 0, totalMinor: 0 },
  );

  return { lines: priced, totals };
}
