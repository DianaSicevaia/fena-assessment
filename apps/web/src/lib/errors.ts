import { ApiError } from '../api/client';

/**
 * Customer-facing wording for the API's stable error codes. Unknown codes fall back to
 * the server message, so a new backend error is still shown sensibly.
 */
const MESSAGES: Record<string, string> = {
  CUSTOMER_NOT_FOUND: 'We could not find a customer with this email address.',
  PRODUCT_NOT_FOUND: 'One of the products is no longer available.',
  PRODUCT_NOT_AVAILABLE_IN_CURRENCY: 'One of the products is not sold in your currency.',
  INSUFFICIENT_STOCK: 'Not enough stock for one of the products. Please reduce the quantity.',
  COUPON_NOT_FOUND: 'This coupon code is not valid for your account.',
  COUPON_EXPIRED: 'This coupon has expired.',
  COUPON_ALREADY_USED: 'This coupon has already been used.',
  COUPON_INVALID: 'This coupon cannot be applied.',
  COUPON_NOT_APPLICABLE: 'This coupon does not apply to any product in your cart.',
  ORDER_NOT_FOUND: 'Order not found.',
  ORDER_EXPIRED: 'The 10-minute payment window has closed. The order has been cancelled.',
  PAYMENT_IN_PROGRESS: 'A payment for this order is already being processed (perhaps in another tab). Please wait a moment.',
  INVALID_STATE: 'This action is no longer possible for the order. The page has been refreshed.',
  IDEMPOTENCY_KEY_REUSED: 'This request conflicts with an earlier one. Please try again.',
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return MESSAGES[err.code] ?? err.message;
  return err instanceof Error ? err.message : 'Something went wrong.';
}

export const isCouponError = (err: unknown): err is ApiError => err instanceof ApiError && err.code.startsWith('COUPON_');

export const newIdempotencyKey = (): string => crypto.randomUUID();
