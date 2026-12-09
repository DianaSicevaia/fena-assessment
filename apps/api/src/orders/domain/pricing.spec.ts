import { describe, expect, it } from 'vitest';
import { priceOrder, type PricingLineInput } from './pricing';
import { STANDARD_VAT_RATES_BP } from './vat';

const chair: PricingLineInput = { productId: 'chair', category: 'furniture', unitPriceMinor: 10000, quantity: 2 };
const laptop: PricingLineInput = { productId: 'laptop', category: 'electronics', unitPriceMinor: 50000, quantity: 1 };
const candle: PricingLineInput = { productId: 'candle', category: null, unitPriceMinor: 1250, quantity: 3 };

describe('priceOrder', () => {
  it('matches the worked example in docs/01 §3.7 (GB, 10% furniture coupon)', () => {
    const result = priceOrder([chair, laptop], { percentageBp: 1000, category: 'furniture' }, STANDARD_VAT_RATES_BP.GB);

    expect(result.lines.map((l) => [l.lineSubtotalMinor, l.lineDiscountMinor, l.lineNetMinor, l.lineVatMinor, l.lineTotalMinor])).toEqual([
      [20000, 2000, 18000, 3600, 21600],
      [50000, 0, 50000, 10000, 60000],
    ]);
    expect(result.totals).toEqual({
      subtotalMinor: 70000,
      discountMinor: 2000,
      netMinor: 68000,
      vatMinor: 13600,
      totalMinor: 81600,
    });
  });

  it('charges no discount without a coupon and uses the IE rate', () => {
    const { totals } = priceOrder([laptop], null, STANDARD_VAT_RATES_BP.IE);
    expect(totals).toEqual({ subtotalMinor: 50000, discountMinor: 0, netMinor: 50000, vatMinor: 11500, totalMinor: 61500 });
  });

  it('applies an all-products coupon to uncategorised lines too', () => {
    const { lines } = priceOrder([candle, laptop], { percentageBp: 1000, category: null }, 2000);
    expect(lines.every((l) => l.discountApplied)).toBe(true);
    expect(lines[0]!.lineDiscountMinor).toBe(375); // 10% of 3750
  });

  it('does not apply a category coupon to uncategorised lines', () => {
    const { lines } = priceOrder([candle], { percentageBp: 1000, category: 'furniture' }, 2000);
    expect(lines[0]!.discountApplied).toBe(false);
    expect(lines[0]!.lineDiscountMinor).toBe(0);
  });

  it('handles fractional coupon percentages exactly (12.5%)', () => {
    // 3 × 24999 = 74997; 12.5% = 9374.625 → 9375; net 65622; VAT 23% = 15093.06 → 15093
    const { totals } = priceOrder(
      [{ productId: 'hp', category: 'electronics', unitPriceMinor: 24999, quantity: 3 }],
      { percentageBp: 1250, category: null },
      2300,
    );
    expect(totals).toEqual({ subtotalMinor: 74997, discountMinor: 9375, netMinor: 65622, vatMinor: 15093, totalMinor: 80715 });
  });

  it('gives a zero total with a 100% coupon', () => {
    const { totals } = priceOrder([chair, candle], { percentageBp: 10000, category: null }, 2000);
    expect(totals).toMatchObject({ discountMinor: 23750, netMinor: 0, vatMinor: 0, totalMinor: 0 });
  });

  it('keeps totals equal to the sum of lines when per-line rounding differs from order-level rounding', () => {
    // Each line's VAT is 0.2p → 0p; order-level rounding would give 1p. Line-level is the documented rule.
    const tiny = [1, 2, 3].map((i) => ({ productId: `p${i}`, category: null, unitPriceMinor: 1, quantity: 1 }));
    const { lines, totals } = priceOrder(tiny, null, 2000);
    expect(lines.every((l) => l.lineVatMinor === 0)).toBe(true);
    expect(totals.vatMinor).toBe(0);
    expect(totals.totalMinor).toBe(lines.reduce((s, l) => s + l.lineTotalMinor, 0));
  });

  it('upholds net = subtotal − discount and total = net + vat on every line', () => {
    const { lines, totals } = priceOrder([chair, laptop, candle], { percentageBp: 1733, category: null }, 2300);
    for (const l of lines) {
      expect(l.lineNetMinor).toBe(l.lineSubtotalMinor - l.lineDiscountMinor);
      expect(l.lineTotalMinor).toBe(l.lineNetMinor + l.lineVatMinor);
    }
    expect(totals.netMinor).toBe(totals.subtotalMinor - totals.discountMinor);
    expect(totals.totalMinor).toBe(totals.netMinor + totals.vatMinor);
  });

  it('rejects empty orders and invalid quantities', () => {
    expect(() => priceOrder([], null, 2000)).toThrow(RangeError);
    expect(() => priceOrder([{ ...chair, quantity: 0 }], null, 2000)).toThrow(RangeError);
  });
});
