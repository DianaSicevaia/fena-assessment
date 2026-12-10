import { Injectable } from '@nestjs/common';
import { dbNow, UUID_RE } from '../common/db';
import { DomainError } from '../common/errors';
import { canTransition, transition } from '../orders/domain/order-state-machine';
import { lockOrder } from '../orders/order-lock';
import type { OrderDetailDto } from '../orders/order.mapper';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';

/** Payload of the `RefundRequested` outbox event and of the refund job. */
export interface RefundJobData {
  orderId: string;
  refundId: string;
}

@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  /**
   * Requests a full refund (docs/01 §4.2). Only records the intent: the order moves to
   * `refund_pending` and a `RefundRequested` event is written to the outbox in the same
   * transaction; the worker calls the provider. The request never waits for the provider.
   *
   * Naturally idempotent: an order has at most one full refund, so repeating the request
   * while the refund is pending or done returns the current state (`created: false`)
   * instead of an error. A refund that finally failed can be requested again.
   */
  async request(orderId: string): Promise<{ order: OrderDetailDto; created: boolean }> {
    if (!UUID_RE.test(orderId)) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');

    const created = await this.prisma.$transaction(async (tx) => {
      const now = await dbNow(tx);
      const order = await lockOrder(tx, orderId);

      if (order.paymentStatus === 'refund_pending' || order.paymentStatus === 'refunded') return false;
      if (!canTransition(order, 'REFUND_REQUESTED')) {
        throw new DomainError('INVALID_STATE', `Only a paid order can be refunded (payment status is ${order.paymentStatus})`, {
          paymentStatus: order.paymentStatus,
        });
      }
      const next = transition(order, 'REFUND_REQUESTED');

      await tx.order.update({ where: { id: orderId }, data: { ...next, version: { increment: 1 } } });

      // refunds.order_id is unique: a failed refund is re-requested by resetting its row.
      const refund = await tx.refund.upsert({
        where: { orderId },
        create: { orderId, amountMinor: order.totalMinor, currency: order.currency, requestedAt: now },
        update: { status: 'pending', attempts: 0, lastError: null, providerReference: null, requestedAt: now, completedAt: null },
      });

      await tx.orderEvent.create({
        data: {
          orderId,
          type: 'REFUND_REQUESTED',
          fromStatus: order.paymentStatus,
          toStatus: next.paymentStatus,
          createdAt: now,
          metadata: { refundId: refund.id, amountMinor: refund.amountMinor },
        },
      });
      const payload: RefundJobData = { orderId, refundId: refund.id };
      await tx.outboxEvent.create({ data: { type: 'RefundRequested', aggregateId: orderId, payload: { ...payload }, createdAt: now } });
      return true;
    });

    return { order: await this.orders.getById(orderId), created };
  }
}
