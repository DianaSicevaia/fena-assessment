import { Injectable } from '@nestjs/common';
import { dbNow, isUniqueViolation, UUID_RE, type Db } from '../common/db';
import { DomainError } from '../common/errors';
import { canTransition, transition, type OrderEvent } from '../orders/domain/order-state-machine';
import type { OrderStatus, PaymentStatus } from '../orders/domain/types';
import type { OrderDetailDto } from '../orders/order.mapper';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentGateway, type SimulatedOutcome } from './payment-gateway';

interface LockedOrder {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  expiresAt: Date;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly gateway: PaymentGateway,
  ) {}

  /**
   * Records a (simulated) payment attempt and applies its result (docs/01 §4.2).
   *
   * The provider is called OUTSIDE the database transaction so that a slow provider never
   * holds row locks. The transaction then locks the order row and re-checks state and the
   * payment window with the database clock, so a concurrent payment or the expiry sweeper
   * cannot both win.
   */
  async attempt(
    orderId: string,
    outcome: SimulatedOutcome,
    idempotencyKey?: string,
  ): Promise<{ order: OrderDetailDto; created: boolean }> {
    if (!UUID_RE.test(orderId)) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');

    if (idempotencyKey) {
      const replay = await this.replay(orderId, idempotencyKey);
      if (replay) return { order: replay, created: false };
    }

    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
    // Fail fast before touching the provider; authoritative check happens under lock below.
    assertPayable(order, new Date());

    const result = await this.gateway.charge({
      orderId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      simulate: outcome,
    });
    const event: OrderEvent = result.ok ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED';

    try {
      await this.prisma.$transaction(async (tx) => {
        const now = await dbNow(tx);
        const locked = await lockOrder(tx, orderId);
        // In production a successful charge rejected here (window closed meanwhile) must
        // trigger an automatic refund with the provider; see docs/01 §9.6.
        assertPayable(locked, now);
        const next = transition(locked, event);

        await tx.order.update({
          where: { id: orderId },
          data: { ...next, paidAt: result.ok ? now : undefined, version: { increment: 1 } },
        });
        await tx.paymentAttempt.create({
          data: {
            orderId,
            outcome: result.ok ? 'succeeded' : 'failed',
            failureReason: result.ok ? null : result.failureReason,
            amountMinor: order.totalMinor,
            currency: order.currency,
            providerReference: result.providerReference,
            idempotencyKey: idempotencyKey ?? null,
            createdAt: now,
          },
        });
        await tx.orderEvent.create({
          data: {
            orderId,
            type: event,
            fromStatus: locked.paymentStatus,
            toStatus: next.paymentStatus,
            createdAt: now,
            metadata: { providerReference: result.providerReference, ...(result.ok ? {} : { failureReason: result.failureReason }) },
          },
        });

        if (result.ok) await this.onPaid(tx, orderId, order.customerId, order.customerEmail, now);
      });
    } catch (err) {
      if (idempotencyKey && isUniqueViolation(err)) {
        const replay = await this.replay(orderId, idempotencyKey);
        if (replay) return { order: replay, created: false };
      }
      throw err;
    }

    return { order: await this.orders.getById(orderId), created: true };
  }

  /** Side effects of a successful payment, in the same transaction as the status change. */
  private async onPaid(tx: Db, orderId: string, customerId: string, customerEmail: string, now: Date): Promise<void> {
    // Reserved coupon becomes redeemed (single-use, never released after this point).
    await tx.discountCoupon.updateMany({
      where: { reservedByOrderId: orderId },
      data: { reservedByOrderId: null, redeemedByOrderId: orderId, redeemedAt: now },
    });
    await tx.customer.update({ where: { id: customerId }, data: { completedOrdersCount: { increment: 1 } } });
    // Transactional outbox: the confirmation email is guaranteed to be sent eventually,
    // and never delays or endangers the payment itself.
    await tx.outboxEvent.create({
      data: { type: 'OrderPaid', aggregateId: orderId, payload: { orderId }, createdAt: now },
    });
    // Visible delivery state for the UI and support; the worker updates it.
    await tx.emailNotification.create({
      data: { orderId, type: 'order_confirmation', recipient: customerEmail, status: 'pending', createdAt: now },
    });
  }

  private async replay(orderId: string, idempotencyKey: string): Promise<OrderDetailDto | null> {
    const prior = await this.prisma.paymentAttempt.findUnique({ where: { idempotencyKey } });
    if (!prior) return null;
    if (prior.orderId !== orderId) {
      throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    return this.orders.getById(orderId);
  }
}

async function lockOrder(tx: Db, orderId: string): Promise<LockedOrder> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT order_status::text AS "orderStatus", payment_status::text AS "paymentStatus", expires_at AS "expiresAt"
      FROM orders WHERE id = ${orderId}::uuid
       FOR UPDATE`;
  if (!rows[0]) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
  return rows[0];
}

function assertPayable(order: LockedOrder, now: Date): void {
  if (!canTransition(order, 'PAYMENT_SUCCEEDED')) {
    throw new DomainError('INVALID_STATE', `Order cannot be paid when payment status is ${order.paymentStatus}`, {
      paymentStatus: order.paymentStatus,
    });
  }
  if (now >= order.expiresAt) {
    throw new DomainError('ORDER_EXPIRED', 'The payment window for this order has closed', {
      expiresAt: order.expiresAt.toISOString(),
    });
  }
}
