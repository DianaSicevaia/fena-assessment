import type { ConfigService } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';

export const MAINTENANCE_QUEUE = 'maintenance';
export const EXPIRE_ORDERS_JOB = 'expire-orders';
export const NOTIFICATIONS_QUEUE = 'notifications';
export const REFUNDS_QUEUE = 'refunds';
export const PROCESS_REFUND_JOB = 'process-refund';

export function redisConnection(config: ConfigService): ConnectionOptions {
  return {
    url: config.get<string>('REDIS_URL') ?? 'redis://localhost:6379',
    // Required by BullMQ workers: blocking commands must not be retried by the client.
    maxRetriesPerRequest: null,
  };
}

/** Key prefix, so several environments (or test runs) can share one Redis. */
export function queuePrefix(config: ConfigService): string {
  return config.get<string>('QUEUE_PREFIX') ?? 'fena';
}

export interface RetryPolicy {
  attempts: number;
  baseDelayMs: number;
}

/**
 * Default: 8 attempts with exponential backoff from 5 s (5, 10, 20 … 320 s),
 * i.e. about 10 minutes of retries before the notification is marked failed.
 */
export function emailRetryPolicy(config: ConfigService): RetryPolicy {
  return {
    attempts: Number(config.get('EMAIL_MAX_ATTEMPTS') ?? 8),
    baseDelayMs: Number(config.get('EMAIL_RETRY_BASE_DELAY_MS') ?? 5_000),
  };
}

/**
 * Default: 5 attempts with exponential backoff from 2 s (2, 4, 8, 16 s), i.e. about
 * 30 seconds before the refund is marked failed and the order is `paid` again. Short on
 * purpose: the customer is waiting to see the result and can simply request it again.
 */
export function refundRetryPolicy(config: ConfigService): RetryPolicy {
  return {
    attempts: Number(config.get('REFUND_MAX_ATTEMPTS') ?? 5),
    baseDelayMs: Number(config.get('REFUND_RETRY_BASE_DELAY_MS') ?? 2_000),
  };
}
