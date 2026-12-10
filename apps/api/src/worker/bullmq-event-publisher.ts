import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { EmailJobData } from '../notifications/email-notification.processor';
import { EventPublisher, type OutboxMessage } from '../outbox/event-publisher';
import { emailRetryPolicy, NOTIFICATIONS_QUEUE, queuePrefix, redisConnection } from './queue-config';

const DAY_S = 24 * 60 * 60;

/** Routes outbox events to BullMQ queues. jobId = outbox event id → re-publishing is a no-op. */
@Injectable()
export class BullMqEventPublisher extends EventPublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(BullMqEventPublisher.name);
  private readonly notifications: Queue<EmailJobData>;

  constructor(private readonly config: ConfigService) {
    super();
    this.notifications = new Queue<EmailJobData>(NOTIFICATIONS_QUEUE, {
      connection: redisConnection(config),
      prefix: queuePrefix(config),
    });
  }

  async publish(message: OutboxMessage): Promise<void> {
    switch (message.type) {
      case 'OrderPaid':
        await this.enqueueEmail(message.id, { orderId: message.aggregateId, type: 'order_confirmation' });
        return;
      default:
        // Unknown types are acknowledged so they cannot block the outbox; they remain in
        // the table for inspection.
        this.logger.warn(`No route for outbox event type ${message.type} (${message.id})`);
    }
  }

  private async enqueueEmail(jobId: string, data: EmailJobData): Promise<void> {
    const retry = emailRetryPolicy(this.config);
    await this.notifications.add(data.type, data, {
      jobId,
      attempts: retry.attempts,
      backoff: { type: 'exponential', delay: retry.baseDelayMs },
      // Keep ids long enough for deduplication; keep failures for inspection.
      removeOnComplete: { age: 7 * DAY_S },
      removeOnFail: { age: 30 * DAY_S },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.notifications.close();
  }
}
