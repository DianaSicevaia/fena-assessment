import { HttpStatus } from '@nestjs/common';

/**
 * Every business error has a stable machine-readable code that the UI can switch on.
 * HTTP status is derived from the code, so services never think in HTTP terms.
 */
export const ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: HttpStatus.BAD_REQUEST,
  CUSTOMER_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRODUCT_NOT_FOUND: HttpStatus.NOT_FOUND,
  ORDER_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRODUCT_NOT_AVAILABLE_IN_CURRENCY: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_NOT_FOUND: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_EXPIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_ALREADY_USED: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_NOT_APPLICABLE: HttpStatus.UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_KEY_REUSED: HttpStatus.UNPROCESSABLE_ENTITY,
  INSUFFICIENT_STOCK: HttpStatus.CONFLICT,
  INVALID_STATE: HttpStatus.CONFLICT,
  /** The 10-minute payment window has elapsed (even if the sweeper has not marked it yet). */
  ORDER_EXPIRED: HttpStatus.CONFLICT,
  /** Another payment attempt for this order is with the provider right now. */
  PAYMENT_IN_PROGRESS: HttpStatus.CONFLICT,
} as const satisfies Record<string, HttpStatus>;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }

  get httpStatus(): HttpStatus {
    return ERROR_HTTP_STATUS[this.code];
  }
}
