import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker } from 'bullmq';
import { EmailNotificationProcessor, type EmailJobData } from '../notifications/email-notification.processor';
import { NOTIFICATIONS_QUEUE, queuePrefix, redisConnection } from './queue-config';

/** BullMQ consumer for the notifications queue; retries/backoff come from the job options. */
@Injectable()
export class EmailConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EmailConsumer.name);
  private worker?: Worker<EmailJobData>;

  constructor(
    private readonly config: ConfigService,
    private readonly processor: EmailNotificationProcessor,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<EmailJobData>(
      NOTIFICATIONS_QUEUE,
      (job) => this.processor.process(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 }),
      {
        connection: redisConnection(this.config),
        prefix: queuePrefix(this.config),
        concurrency: Number(this.config.get('EMAIL_CONCURRENCY') ?? 5),
      },
    );
    this.worker.on('error', (err) => this.logger.error(`Email worker error: ${err.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
