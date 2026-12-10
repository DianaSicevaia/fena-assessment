import type { ConfigService } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';

export const MAINTENANCE_QUEUE = 'maintenance';
export const EXPIRE_ORDERS_JOB = 'expire-orders';
export const NOTIFICATIONS_QUEUE = 'notifications';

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

export interface EmailRetryPolicy {
  attempts: number;
  baseDelayMs: number;
}

/**
 * Default: 8 attempts with exponential backoff from 5 s (5, 10, 20 … 320 s),
 * i.e. about 10 minutes of retries before the notification is marked failed.
 */
export function emailRetryPolicy(config: ConfigService): EmailRetryPolicy {
  return {
    attempts: Number(config.get('EMAIL_MAX_ATTEMPTS') ?? 8),
    baseDelayMs: Number(config.get('EMAIL_RETRY_BASE_DELAY_MS') ?? 5_000),
  };
}
