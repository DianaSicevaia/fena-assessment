import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { dbNow, isUniqueViolation, UUID_RE, type Db } from '../common/db';
import { DomainError } from '../common/errors';
import { canTransition, transition, type OrderEvent } from '../orders/domain/order-state-machine';
import { lockOrder, type LockedOrder } from '../orders/order-lock';
import type { OrderDetailDto } from '../orders/order.mapper';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentGateway, type ChargeResult, type SimulatedOutcome } from './payment-gateway';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly gateway: PaymentGateway,
    config: ConfigService,
  ) {
    this.claimTtlMs = Number(config.get('PAYMENT_CLAIM_TTL_SECONDS') ?? 30) * 1000;
  }

  /** How long one attempt may hold the order while waiting for the provider. */
  private readonly claimTtlMs: number;

  /**
   * Records a (simulated) payment attempt and applies its result (docs/01 §4.2, §4.3).
   *
   * Three steps, so that a slow provider never holds row locks and a customer is never
   * charged twice:
   *
   * 1. **Claim** (short transaction, order row locked): check the state and the payment
   *    window against the database clock, refuse if another attempt holds the order
   *    (`PAYMENT_IN_PROGRESS`), then store this attempt's id with a short expiry. A second
   *    "Pay" in another tab therefore never reaches the provider.
   * 2. **Charge** outside any transaction, with the attempt id as the provider's
   *    idempotency key.
   * 3. **Complete** (order row locked): only the attempt that still holds the claim may
   *    write the result. The window is not checked again: the attempt started inside it,
   *    and the expiry sweeper skips claimed orders, so a charge that succeeds a moment
   *    after the deadline is recorded instead of being taken and then refused.
   *
   * If the process dies between the steps, the claim lapses (`PAYMENT_CLAIM_TTL_SECONDS`)
   * and the order can be paid or expired again.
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

    const claim = await this.claim(orderId);

    let result: ChargeResult;
    try {
      result = await this.gateway.charge({
        orderId,
        amountMinor: claim.order.totalMinor,
        currency: claim.order.currency,
        idempotencyKey: claim.id,
        simulate: outcome,
      });
    } catch (err) {
      // No result from the provider: free the order at once instead of waiting for the
      // claim to lapse. (A real adapter would first ask the provider whether the charge
      // went through, using the same idempotency key.)
      await this.release(orderId, claim.id).catch(() => undefined);
      throw err;
    }

    try {
      await this.complete(orderId, claim.id, result, idempotencyKey);
    } catch (err) {
      if (idempotencyKey && isUniqueViolation(err)) {
        const replay = await this.replay(orderId, idempotencyKey);
        if (replay) return { order: replay, created: false };
      }
      throw err;
    }

    return { order: await this.orders.getById(orderId), created: true };
  }

  /** Step 1: reserve the order for this attempt. */
  private async claim(orderId: string): Promise<{ id: string; order: LockedOrder }> {
    return this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      // After the lock: a request that waited behind another one must see the time it
      // actually gets to write, or it could slip past expires_at.
      const now = await dbNow(tx);
      assertPayable(order, now);
      if (order.paymentClaimExpiresAt && order.paymentClaimExpiresAt > now) {
        throw new DomainError('PAYMENT_IN_PROGRESS', 'A payment for this order is already being processed', {
          retryAfterSeconds: Math.ceil((order.paymentClaimExpiresAt.getTime() - now.getTime()) / 1000),
        });
      }
      const id = randomUUID();
      await tx.order.update({
        where: { id: orderId },
        data: { paymentClaimId: id, paymentClaimExpiresAt: new Date(now.getTime() + this.claimTtlMs) },
      });
      return { id, order };
    });
  }

  /** Step 3: record the provider's answer, if this attempt still holds the order. */
  private async complete(orderId: string, claimId: string, result: ChargeResult, idempotencyKey?: string): Promise<void> {
    const event: OrderEvent = result.ok ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED';
    await this.prisma.$transaction(async (tx) => {
      const locked = await lockOrder(tx, orderId);
      const now = await dbNow(tx);
      if (locked.paymentClaimId !== claimId) {
        // The claim lapsed (the provider took longer than PAYMENT_CLAIM_TTL_SECONDS) and the
        // order was expired or claimed again meanwhile. In production a successful charge
        // rejected here must be refunded automatically; see docs/01 §9.6.
        if (locked.paymentStatus === 'expired') {
          throw new DomainError('ORDER_EXPIRED', 'The payment window for this order closed before the payment was confirmed');
        }
        throw new DomainError('INVALID_STATE', 'The payment took too long to confirm and was not applied', {
          paymentStatus: locked.paymentStatus,
        });
      }
      const next = transition(locked, event);

      await tx.order.update({
        where: { id: orderId },
        data: {
          ...next,
          paidAt: result.ok ? now : undefined,
          paymentClaimId: null,
          paymentClaimExpiresAt: null,
          version: { increment: 1 },
        },
      });
      await tx.paymentAttempt.create({
        data: {
          orderId,
          outcome: result.ok ? 'succeeded' : 'failed',
          failureReason: result.ok ? null : result.failureReason,
          amountMinor: locked.totalMinor,
          currency: locked.currency,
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

      if (result.ok) await this.onPaid(tx, orderId, locked.customerId, locked.customerEmail, now);
    });
  }

  /** Gives the order back after an attempt that got no answer from the provider. */
  private async release(orderId: string, claimId: string): Promise<void> {
    await this.prisma.order.updateMany({
      where: { id: orderId, paymentClaimId: claimId },
      data: { paymentClaimId: null, paymentClaimExpiresAt: null },
    });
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

type PayableCheck = Pick<LockedOrder, 'orderStatus' | 'paymentStatus' | 'expiresAt'>;

function assertPayable(order: PayableCheck, now: Date): void {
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
