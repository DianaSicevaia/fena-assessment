import { describe, expect, it } from 'vitest';
import { checkCouponEligibility, type CouponState } from './coupon-eligibility';

const active: CouponState = {
  expired: false,
  percentageBp: 1000,
  category: null,
  reservedByOrderId: null,
  redeemedByOrderId: null,
};

describe('checkCouponEligibility', () => {
  it('accepts an active all-products coupon', () => {
    expect(checkCouponEligibility(active, ['electronics'])).toEqual({ eligible: true });
  });

  it('accepts a category coupon when at least one line matches', () => {
    expect(checkCouponEligibility({ ...active, category: 'furniture' }, ['electronics', 'furniture'])).toEqual({ eligible: true });
  });

  it.each<[string, CouponState | null, (string | null)[], string]>([
    ['unknown code / other customer', null, ['furniture'], 'COUPON_NOT_FOUND'],
    ['expired', { ...active, expired: true }, ['furniture'], 'COUPON_EXPIRED'],
    ['already redeemed', { ...active, redeemedByOrderId: 'o1' }, ['furniture'], 'COUPON_ALREADY_USED'],
    ['reserved by another unpaid order', { ...active, reservedByOrderId: 'o2' }, ['furniture'], 'COUPON_ALREADY_USED'],
    ['out-of-range percentage', { ...active, percentageBp: 0 }, ['furniture'], 'COUPON_INVALID'],
    ['category not in order', { ...active, category: 'furniture' }, ['electronics', null], 'COUPON_NOT_APPLICABLE'],
  ])('rejects %s', (_name, coupon, categories, reason) => {
    expect(checkCouponEligibility(coupon, categories as never)).toEqual({ eligible: false, reason });
  });

  it('reports expiry before usage so the customer gets the most useful reason', () => {
    expect(checkCouponEligibility({ ...active, expired: true, redeemedByOrderId: 'o1' }, [null])).toEqual({
      eligible: false,
      reason: 'COUPON_EXPIRED',
    });
  });
});
