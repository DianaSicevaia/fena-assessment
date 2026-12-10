import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher, type OutboxMessage } from './event-publisher';

/**
 * Transactional outbox relay (docs/01 §5): moves events committed in `outbox_events`
 * to the message broker.
 *
 * Guarantees:
 * - nothing is lost: an event stays unpublished until the broker accepted it;
 * - no double publishing across worker instances: rows are claimed with SKIP LOCKED;
 * - a crash between "published" and "marked" re-publishes with the same id, which the
 *   publisher deduplicates (BullMQ jobId).
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly intervalMs: number;
  private readonly batchSize = 50;
  private running = false;
  private loop?: Promise<void>;
  private wake?: () => void;

  constructor(
    private readonly prisma: PrismaService,
    private readonly publisher: EventPublisher,
    config: ConfigService,
  ) {
    this.intervalMs = Number(config.get('OUTBOX_POLL_INTERVAL_MS') ?? 1000);
  }

  /** Publishes one batch. Returns the number of events published. */
  async publishPending(limit = this.batchSize): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const events = await tx.$queryRaw<OutboxMessage[]>`
          SELECT id, type, aggregate_id AS "aggregateId", payload
            FROM outbox_events
           WHERE published_at IS NULL
           ORDER BY created_at
           LIMIT ${limit}
             FOR UPDATE SKIP LOCKED`;
        if (events.length === 0) return 0;

        // If any publish fails the transaction rolls back and the whole batch is retried;
        // already-published events are deduplicated by id.
        for (const event of events) await this.publisher.publish(event);

        await tx.outboxEvent.updateMany({
          where: { id: { in: events.map((e) => e.id) } },
          data: { publishedAt: new Date() },
        });
        return events.length;
      },
      { timeout: 30_000 },
    );
  }

  onApplicationBootstrap(): void {
    this.running = true;
    this.loop = this.run();
    this.logger.log(`Outbox relay polling every ${this.intervalMs} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
  }

  private async run(): Promise<void> {
    let failures = 0;
    while (this.running) {
      let delay = this.intervalMs;
      try {
        const published = await this.publishPending();
        failures = 0;
        if (published > 0) this.logger.log(`Published ${published} outbox event(s)`);
        if (published === this.batchSize) delay = 0; // backlog: keep draining
      } catch (err) {
        failures += 1;
        // Broker or DB unavailable: back off (max 30 s); events stay safely in the outbox.
        delay = Math.min(this.intervalMs * 2 ** failures, 30_000);
        this.logger.warn(`Outbox publish failed (${failures}x), retrying in ${delay} ms: ${(err as Error).message}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
}
