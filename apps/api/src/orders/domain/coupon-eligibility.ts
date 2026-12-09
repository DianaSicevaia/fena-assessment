import { couponAppliesTo } from './pricing';
import type { ProductCategory } from './types';

export interface CouponState {
  expired: boolean;
  percentageBp: number;
  category: ProductCategory | null;
  reservedByOrderId: string | null;
  redeemedByOrderId: string | null;
}

export type CouponRejection =
  | 'COUPON_NOT_FOUND'
  | 'COUPON_EXPIRED'
  | 'COUPON_ALREADY_USED'
  | 'COUPON_INVALID'
  | 'COUPON_NOT_APPLICABLE';

export type CouponEligibility = { eligible: true } | { eligible: false; reason: CouponRejection };

/**
 * Coupon rules from docs/01 §3.5. Ownership is enforced by the caller, which only
 * looks the code up among the ordering customer's own coupons (not found → null).
 */
export function checkCouponEligibility(
  coupon: CouponState | null,
  orderCategories: readonly (ProductCategory | null)[],
): CouponEligibility {
  if (coupon === null) return { eligible: false, reason: 'COUPON_NOT_FOUND' };
  if (coupon.expired) return { eligible: false, reason: 'COUPON_EXPIRED' };
  if (coupon.redeemedByOrderId !== null || coupon.reservedByOrderId !== null) {
    return { eligible: false, reason: 'COUPON_ALREADY_USED' };
  }
  if (coupon.percentageBp <= 0 || coupon.percentageBp > 10_000) {
    return { eligible: false, reason: 'COUPON_INVALID' };
  }
  if (!orderCategories.some((category) => couponAppliesTo(coupon, category))) {
    return { eligible: false, reason: 'COUPON_NOT_APPLICABLE' };
  }
  return { eligible: true };
}
