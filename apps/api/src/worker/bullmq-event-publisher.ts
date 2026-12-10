import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, type JobsOptions } from 'bullmq';
import type { EmailJobData } from '../notifications/email-notification.processor';
import { EventPublisher, type OutboxMessage } from '../outbox/event-publisher';
import type { RefundJobData } from '../refunds/refunds.service';
import {
  emailRetryPolicy,
  NOTIFICATIONS_QUEUE,
  PROCESS_REFUND_JOB,
  queuePrefix,
  redisConnection,
  REFUNDS_QUEUE,
  refundRetryPolicy,
  type RetryPolicy,
} from './queue-config';

const DAY_S = 24 * 60 * 60;

/** Routes outbox events to BullMQ queues. jobId = outbox event id → re-publishing is a no-op. */
@Injectable()
export class BullMqEventPublisher extends EventPublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(BullMqEventPublisher.name);
  private readonly notifications: Queue<EmailJobData>;
  private readonly refunds: Queue<RefundJobData>;

  constructor(private readonly config: ConfigService) {
    super();
    const options = { connection: redisConnection(config), prefix: queuePrefix(config) };
    this.notifications = new Queue<EmailJobData>(NOTIFICATIONS_QUEUE, options);
    this.refunds = new Queue<RefundJobData>(REFUNDS_QUEUE, options);
  }

  async publish(message: OutboxMessage): Promise<void> {
    switch (message.type) {
      case 'OrderPaid':
        await this.enqueueEmail(message.id, { orderId: message.aggregateId, type: 'order_confirmation' });
        return;
      case 'OrderRefunded':
        await this.enqueueEmail(message.id, { orderId: message.aggregateId, type: 'refund_confirmation' });
        return;
      case 'RefundRequested':
        await this.refunds.add(PROCESS_REFUND_JOB, message.payload as RefundJobData, {
          jobId: message.id,
          ...jobOptions(refundRetryPolicy(this.config)),
        });
        return;
      default:
        // Unknown types are acknowledged so they cannot block the outbox; they remain in
        // the table for inspection.
        this.logger.warn(`No route for outbox event type ${message.type} (${message.id})`);
    }
  }

  private async enqueueEmail(jobId: string, data: EmailJobData): Promise<void> {
    await this.notifications.add(data.type, data, { jobId, ...jobOptions(emailRetryPolicy(this.config)) });
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.notifications.close(), this.refunds.close()]);
  }
}

function jobOptions(retry: RetryPolicy): JobsOptions {
  return {
    attempts: retry.attempts,
    backoff: { type: 'exponential', delay: retry.baseDelayMs },
    // Keep ids long enough for deduplication; keep failures for inspection and replay.
    removeOnComplete: { age: 7 * DAY_S },
    removeOnFail: { age: 30 * DAY_S },
  };
}
