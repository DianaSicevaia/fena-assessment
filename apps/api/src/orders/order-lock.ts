import type { Db } from '../common/db';
import { DomainError } from '../common/errors';
import type { Currency, OrderStatus, PaymentStatus } from './domain/types';

export interface LockedOrder {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  expiresAt: Date;
  customerId: string;
  customerEmail: string;
  totalMinor: number;
  currency: Currency;
  /** Payment attempt currently with the provider, if any (see PaymentsService). */
  paymentClaimId: string | null;
  paymentClaimExpiresAt: Date | null;
}

/**
 * Locks the order row for the rest of the transaction (`SELECT … FOR UPDATE`) and returns
 * its current state. Every status transition starts here, so concurrent requests on the
 * same order (double click, pay vs. expire, refund vs. refund) are serialised and each
 * one re-checks the state the previous one left behind.
 */
export async function lockOrder(tx: Db, orderId: string): Promise<LockedOrder> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT order_status::text   AS "orderStatus",
           payment_status::text AS "paymentStatus",
           expires_at           AS "expiresAt",
           customer_id          AS "customerId",
           customer_email       AS "customerEmail",
           total_minor          AS "totalMinor",
           currency::text       AS "currency",
           payment_claim_id::text   AS "paymentClaimId",
           payment_claim_expires_at AS "paymentClaimExpiresAt"
      FROM orders
     WHERE id = ${orderId}::uuid
       FOR UPDATE`;
  if (!rows[0]) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
  return rows[0];
}
