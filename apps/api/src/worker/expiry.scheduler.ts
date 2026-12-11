import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { OrderExpiryService } from '../orders/order-expiry.service';
import { RefundReconciler } from '../refunds/refund-reconciler';
import { EXPIRE_ORDERS_JOB, MAINTENANCE_QUEUE, queuePrefix, redisConnection } from './queue-config';

/**
 * Runs the maintenance sweeps on a fixed interval, independently of API traffic: order
 * expiry, and re-queueing of refunds stuck in `refund_pending` (RefundReconciler).
 *
 * BullMQ's job scheduler stores the schedule in Redis: however many worker instances
 * start, upserting the same scheduler id keeps a single schedule, and each tick's job
 * is processed by exactly one worker. Restarts lose nothing because the sweep looks at
 * the database state (`expires_at`), not at per-order timers.
 */
@Injectable()
export class ExpiryScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ExpiryScheduler.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly config: ConfigService,
    private readonly expiry: OrderExpiryService,
    private readonly refunds: RefundReconciler,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const connection = redisConnection(this.config);
    const prefix = queuePrefix(this.config);
    const every = Number(this.config.get('EXPIRY_SWEEP_INTERVAL_MS') ?? 15_000);

    this.queue = new Queue(MAINTENANCE_QUEUE, { connection, prefix });
    await this.queue.upsertJobScheduler(
      EXPIRE_ORDERS_JOB,
      { every },
      { name: EXPIRE_ORDERS_JOB, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );

    this.worker = new Worker(
      MAINTENANCE_QUEUE,
      async (job) => {
        if (job.name !== EXPIRE_ORDERS_JOB) return undefined;
        return { expired: await this.expiry.expireDue(), refundsRequeued: await this.refunds.requeueStale() };
      },
      { connection, prefix, concurrency: 1 },
    );
    this.worker.on('failed', (job, err) => this.logger.error(`Job ${job?.name} failed: ${err.message}`));
    this.worker.on('error', (err) => this.logger.error(`Worker error: ${err.message}`));

    this.logger.log(`Order expiry sweep scheduled every ${every} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    // Let the in-flight job finish so a sweep is never cut off mid-transaction.
    await this.worker?.close();
    await this.queue?.close();
  }
}
