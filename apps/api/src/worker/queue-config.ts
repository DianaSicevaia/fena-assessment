import type { ConfigService } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';

export const MAINTENANCE_QUEUE = 'maintenance';
export const EXPIRE_ORDERS_JOB = 'expire-orders';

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
