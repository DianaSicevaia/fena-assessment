import { randomBytes } from 'node:crypto';
import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Mailer, SmtpMailer, type MailMessage } from '../src/notifications/mailer';
import { MAINTENANCE_QUEUE, NOTIFICATIONS_QUEUE } from '../src/worker/queue-config';
import { WorkerModule } from '../src/worker/worker.module';
import { createOrder, pay, sleep } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

/**
 * End-to-end through real infrastructure: payment → outbox → relay → Redis/BullMQ →
 * email worker → SMTP → Mailpit. The first two SMTP attempts fail, so the email only
 * arrives thanks to the queue's retry with backoff.
 */
const MAILPIT = 'http://localhost:8025/api/v1';
const prefix = `test-${randomBytes(4).toString('hex')}`;

class FirstAttemptsFail extends Mailer {
  calls = 0;
  constructor(
    private readonly inner: Mailer,
    private readonly failures: number,
  ) {
    super();
  }
  async send(message: MailMessage): Promise<void> {
    this.calls += 1;
    if (this.calls <= this.failures) throw new Error('421 Service temporarily unavailable');
    await this.inner.send(message);
  }
}

let api: TestContext;
let worker: TestingModule;
const mailer = new FirstAttemptsFail(new SmtpMailer(new ConfigService()), 2);

beforeAll(async () => {
  api = await createTestApp();
  await resetDatabase(api.prisma);
  await fetch(`${MAILPIT}/messages`, { method: 'DELETE' });

  Object.assign(process.env, {
    QUEUE_PREFIX: prefix,
    OUTBOX_POLL_INTERVAL_MS: '100',
    EMAIL_RETRY_BASE_DELAY_MS: '100',
    EMAIL_MAX_ATTEMPTS: '5',
    EXPIRY_SWEEP_INTERVAL_MS: '60000',
  });
  worker = await Test.createTestingModule({ imports: [WorkerModule] })
    .overrideProvider(Mailer)
    .useValue(mailer)
    .compile();
  worker.useLogger(false);
  await worker.init();
});

afterAll(async () => {
  await worker?.close();
  await api?.app.close();
  const connection = { url: process.env['REDIS_URL'] ?? 'redis://localhost:6379' };
  for (const name of [NOTIFICATIONS_QUEUE, MAINTENANCE_QUEUE]) {
    const queue = new Queue(name, { connection, prefix });
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

describe('email pipeline', () => {
  it('delivers the confirmation email after transient SMTP failures', async () => {
    const order = await createOrder(api, { items: [{ productId: 'prod-office-chair', quantity: 2 }] });
    const paidAt = Date.now();
    const paid = await pay(api, order.id, 'success').expect(201);
    expect(Date.now() - paidAt).toBeLessThan(2_000); // payment never waits for email

    let status = 'pending';
    for (let i = 0; i < 100 && status !== 'sent'; i++) {
      await sleep(100);
      status = (
        await api.prisma.emailNotification.findUniqueOrThrow({
          where: { orderId_type: { orderId: order.id, type: 'order_confirmation' } },
        })
      ).status;
    }
    expect(status).toBe('sent');
    expect(mailer.calls).toBe(3);

    const notification = await api.prisma.emailNotification.findFirstOrThrow({ where: { orderId: order.id } });
    expect(notification.attempts).toBe(3);

    const inbox = (await (await fetch(`${MAILPIT}/messages`)).json()) as {
      messages: { Subject: string; To: { Address: string }[] }[];
    };
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({
      Subject: `Order #${paid.body.orderNumber} confirmed`,
      To: [{ Address: 'alice@example.com' }],
    });
  });
});
