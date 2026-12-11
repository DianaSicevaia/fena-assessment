import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Safety net for refunds that are stuck in `refund_pending` (docs/01 §5).
 *
 * The refund job normally ends in `refunded` or `failed`. It can stop without either when
 * the database was unavailable while recording the result (possibly after the provider
 * had already refunded), or when the queue lost the job. Such a refund is re-queued by
 * writing a new `RefundRequested` event to the outbox; the worker then calls the provider
 * again with the same idempotency key, so a refund that already happened is only recorded,
 * never paid twice. Duplicate jobs are harmless: the processor re-checks state under lock.
 */
@Injectable()
export class RefundReconciler {
  private readonly logger = new Logger(RefundReconciler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Re-queues refunds pending for longer than `REFUND_STALE_AFTER_MS`; returns how many. */
  async requeueStale(): Promise<number> {
    // Default 10 min: well beyond the job's own retries (≈30 s), so a healthy refund is never touched.
    const staleSeconds = Number(this.config.get('REFUND_STALE_AFTER_MS') ?? 600_000) / 1000;
    const count = await this.prisma.$executeRaw`
      INSERT INTO outbox_events (id, type, aggregate_id, payload, created_at)
      SELECT gen_random_uuid(), 'RefundRequested', r.order_id,
             jsonb_build_object('orderId', r.order_id, 'refundId', r.id), clock_timestamp()
        FROM refunds r
        JOIN orders o ON o.id = r.order_id
       WHERE r.status = 'pending'
         AND o.payment_status = 'refund_pending'
         AND r.requested_at < clock_timestamp() - make_interval(secs => ${staleSeconds}::double precision)
         -- at most one re-queue per interval and refund
         AND NOT EXISTS (
               SELECT 1 FROM outbox_events e
                WHERE e.type = 'RefundRequested'
                  AND e.aggregate_id = r.order_id
                  AND e.created_at > clock_timestamp() - make_interval(secs => ${staleSeconds}::double precision))`;
    if (count > 0) this.logger.warn(`Re-queued ${count} stale refund(s)`);
    return count;
  }
}
