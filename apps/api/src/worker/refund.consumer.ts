import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker } from 'bullmq';
import { RefundProcessor } from '../refunds/refund.processor';
import type { RefundJobData } from '../refunds/refunds.service';
import { queuePrefix, redisConnection, REFUNDS_QUEUE } from './queue-config';

/** BullMQ consumer for the refunds queue; retries/backoff come from the job options. */
@Injectable()
export class RefundConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(RefundConsumer.name);
  private worker?: Worker<RefundJobData>;

  constructor(
    private readonly config: ConfigService,
    private readonly processor: RefundProcessor,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<RefundJobData>(
      REFUNDS_QUEUE,
      (job) => this.processor.process(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 }),
      {
        connection: redisConnection(this.config),
        prefix: queuePrefix(this.config),
        concurrency: Number(this.config.get('REFUND_CONCURRENCY') ?? 5),
      },
    );
    this.worker.on('error', (err) => this.logger.error(`Refund worker error: ${err.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
