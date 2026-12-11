import { Injectable, Logger } from '@nestjs/common';
import { dbNow } from '../common/db';
import { errorMessage, isFinalAttempt, type AttemptInfo } from '../common/jobs';
import { transition } from '../orders/domain/order-state-machine';
import { lockOrder } from '../orders/order-lock';
import { releaseStock } from '../orders/stock';
import { PrismaService } from '../prisma/prisma.service';
import { RefundGateway, type RefundResult } from './refund-gateway';
import type { RefundJobData } from './refunds.service';

export type RefundJobResult = { status: 'refunded' } | { status: 'skipped'; reason: string };

/**
 * Executes one refund request with the provider and applies the result (docs/01 §4.2, §5).
 *
 * The provider is called outside any transaction; the result is then applied under the
 * order row lock, guarded by the state machine, so a duplicate job can never refund or
 * release stock twice. Throwing tells the queue to retry with backoff; after the last
 * attempt the refund is marked `failed` and the order returns to `paid`, so the customer
 * can request it again.
 */
@Injectable()
export class RefundProcessor {
  private readonly logger = new Logger(RefundProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: RefundGateway,
  ) {}

  async process(job: RefundJobData, info: AttemptInfo): Promise<RefundJobResult> {
    const refund = await this.prisma.refund.findUnique({ where: { id: job.refundId } });
    if (!refund) return { status: 'skipped', reason: 'refund record not found' };
    if (refund.status !== 'pending') return { status: 'skipped', reason: `refund is already ${refund.status}` };

    let result: RefundResult;
    try {
      result = await this.gateway.refund({
        refundId: refund.id,
        orderId: refund.orderId,
        amountMinor: refund.amountMinor,
        currency: refund.currency,
        // requestedAt is reset when a failed refund is requested again → one key per request.
        idempotencyKey: `${refund.id}:${refund.requestedAt.getTime()}`,
      });
    } catch (err) {
      const final = isFinalAttempt(info);
      if (final) await this.markFailed(job, errorMessage(err));
      else {
        await this.prisma.refund.updateMany({
          where: { id: refund.id, status: 'pending' },
          data: { attempts: { increment: 1 }, lastError: errorMessage(err) },
        });
      }
      this.logger.warn(
        `Refund for order ${job.orderId} failed (attempt ${info.attempt}/${info.maxAttempts})` +
          (final ? ' — giving up, order is paid again' : ' — will retry'),
      );
      throw err;
    }

    try {
      return await this.complete(job, result);
    } catch (err) {
      // The provider has refunded but the result could not be recorded (e.g. database
      // unavailable). Never mark this refund failed: the customer could then request it
      // again and be refunded twice. Retrying is safe (same provider idempotency key), and
      // after the last attempt RefundReconciler re-queues the still-pending refund.
      if (isFinalAttempt(info)) {
        this.logger.error(
          `Refund for order ${job.orderId} succeeded at the provider (${result.providerReference}) but could not be recorded: ` +
            `${errorMessage(err)} — left pending for the reconciler`,
        );
        await this.prisma.refund
          .updateMany({
            where: { id: refund.id, status: 'pending' },
            data: { lastError: `Refunded by the provider, recording failed: ${errorMessage(err)}` },
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  private async complete(job: RefundJobData, result: RefundResult): Promise<RefundJobResult> {
    const outcome = await this.prisma.$transaction(async (tx): Promise<RefundJobResult> => {
      const now = await dbNow(tx);
      const order = await lockOrder(tx, job.orderId);
      if (order.paymentStatus !== 'refund_pending') {
        return { status: 'skipped', reason: `order payment status is ${order.paymentStatus}` };
      }
      const next = transition(order, 'REFUND_SUCCEEDED');

      await tx.order.update({ where: { id: job.orderId }, data: { ...next, refundedAt: now, version: { increment: 1 } } });
      await tx.refund.update({
        where: { id: job.refundId },
        data: {
          status: 'succeeded',
          attempts: { increment: 1 },
          lastError: null,
          providerReference: result.providerReference,
          completedAt: now,
        },
      });
      // Nothing was shipped (no fulfilment in scope), so the goods go back on sale.
      await releaseStock(tx, [job.orderId]);
      // A refunded order is no longer a completed purchase. The coupon stays redeemed.
      await tx.customer.update({ where: { id: order.customerId }, data: { completedOrdersCount: { decrement: 1 } } });
      await tx.orderEvent.create({
        data: {
          orderId: job.orderId,
          type: 'REFUND_SUCCEEDED',
          fromStatus: order.paymentStatus,
          toStatus: next.paymentStatus,
          createdAt: now,
          metadata: { refundId: job.refundId, providerReference: result.providerReference },
        },
      });
      await tx.outboxEvent.create({
        data: { type: 'OrderRefunded', aggregateId: job.orderId, payload: { orderId: job.orderId }, createdAt: now },
      });
      await tx.emailNotification.create({
        data: { orderId: job.orderId, type: 'refund_confirmation', recipient: order.customerEmail, createdAt: now },
      });
      return { status: 'refunded' };
    });

    if (outcome.status === 'refunded') this.logger.log(`Order ${job.orderId} refunded`);
    return outcome;
  }

  /** Final failure: the refund is `failed` and the order goes back to `confirmed`/`paid`. */
  private async markFailed(job: RefundJobData, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = await dbNow(tx);
      const order = await lockOrder(tx, job.orderId);
      const updated = await tx.refund.updateMany({
        where: { id: job.refundId, status: 'pending' },
        data: { status: 'failed', attempts: { increment: 1 }, lastError: reason, completedAt: now },
      });
      if (updated.count === 0 || order.paymentStatus !== 'refund_pending') return;

      const next = transition(order, 'REFUND_FAILED');
      await tx.order.update({ where: { id: job.orderId }, data: { ...next, version: { increment: 1 } } });
      await tx.orderEvent.create({
        data: {
          orderId: job.orderId,
          type: 'REFUND_FAILED',
          fromStatus: order.paymentStatus,
          toStatus: next.paymentStatus,
          createdAt: now,
          metadata: { refundId: job.refundId, reason },
        },
      });
    });
  }
}
