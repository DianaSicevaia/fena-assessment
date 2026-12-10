import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EmailNotificationProcessor } from '../src/notifications/email-notification.processor';
import { Mailer, type MailMessage } from '../src/notifications/mailer';
import { OrdersService } from '../src/orders/orders.service';
import { EventPublisher, type OutboxMessage } from '../src/outbox/event-publisher';
import { OutboxRelay } from '../src/outbox/outbox-relay';
import { PrismaModule } from '../src/prisma/prisma.module';
import { createOrder, pay } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

/** Broker double: records messages, can be switched to "down". */
class FakePublisher extends EventPublisher {
  published: OutboxMessage[] = [];
  failWhen: (m: OutboxMessage) => boolean = () => false;
  async publish(message: OutboxMessage): Promise<void> {
    if (this.failWhen(message)) throw new Error('Redis unavailable');
    this.published.push(message);
  }
}

/** SMTP double: records messages, fails while `failuresLeft` > 0. */
class FakeMailer extends Mailer {
  sent: MailMessage[] = [];
  failuresLeft = 0;
  async send(message: MailMessage): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('421 Service not available, try again later');
    }
    this.sent.push(message);
  }
}

let api: TestContext;
let workerModule: TestingModule;
let relay: OutboxRelay;
let processor: EmailNotificationProcessor;
const publisher = new FakePublisher();
const mailer = new FakeMailer();

beforeAll(async () => {
  api = await createTestApp();
  // Worker components wired with doubles; not init()-ed, so no background loops run.
  workerModule = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule],
    providers: [
      OrdersService,
      OutboxRelay,
      EmailNotificationProcessor,
      { provide: EventPublisher, useValue: publisher },
      { provide: Mailer, useValue: mailer },
    ],
  }).compile();
  relay = workerModule.get(OutboxRelay);
  processor = workerModule.get(EmailNotificationProcessor);
});

beforeEach(async () => {
  await resetDatabase(api.prisma);
  publisher.published = [];
  publisher.failWhen = () => false;
  mailer.sent = [];
  mailer.failuresLeft = 0;
});

afterAll(async () => {
  await workerModule?.close();
  await api?.app.close();
});

async function paidOrder() {
  const order = await createOrder(api, { items: [{ productId: 'prod-oak-desk', quantity: 1 }], couponCode: 'FURNITURE20' });
  await pay(api, order.id, 'success').expect(201);
  return order;
}

const notification = (orderId: string) =>
  api.prisma.emailNotification.findUniqueOrThrow({ where: { orderId_type: { orderId, type: 'order_confirmation' } } });

const job = (orderId: string) => ({ orderId, type: 'order_confirmation' as const });

describe('outbox relay', () => {
  it('publishes a payment event exactly once and marks it published', async () => {
    const order = await paidOrder();

    expect(await relay.publishPending()).toBe(1);
    expect(publisher.published).toEqual([
      expect.objectContaining({ type: 'OrderPaid', aggregateId: order.id, payload: { orderId: order.id } }),
    ]);
    expect((await api.prisma.outboxEvent.findFirstOrThrow()).publishedAt).not.toBeNull();

    expect(await relay.publishPending()).toBe(0);
    expect(publisher.published).toHaveLength(1);
  });

  it('keeps events while the broker is down, without affecting the payment', async () => {
    publisher.failWhen = () => true;
    const order = await paidOrder();

    await expect(relay.publishPending()).rejects.toThrow('Redis unavailable');
    expect((await api.prisma.outboxEvent.findFirstOrThrow()).publishedAt).toBeNull();
    expect((await api.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe('paid');

    publisher.failWhen = () => false; // broker recovers
    expect(await relay.publishPending()).toBe(1);
  });

  it('retries the whole batch after a partial failure (publisher dedupes by id)', async () => {
    const first = await paidOrder();
    const second = await createOrder(api, { email: 'emma@example.com' });
    await pay(api, second.id, 'success').expect(201);

    publisher.failWhen = (m) => m.aggregateId === second.id;
    await expect(relay.publishPending()).rejects.toThrow();
    expect(await api.prisma.outboxEvent.count({ where: { publishedAt: null } })).toBe(2);

    publisher.failWhen = () => false;
    expect(await relay.publishPending()).toBe(2);
    // The first event went out twice with the same id — BullMQ's jobId makes that a no-op.
    expect(publisher.published.filter((m) => m.aggregateId === first.id)).toHaveLength(2);
    expect(new Set(publisher.published.map((m) => m.id)).size).toBe(2);
  });
});

describe('email notification processor', () => {
  it('starts as pending when the order is paid and is visible on the order', async () => {
    const order = await paidOrder();
    const res = await request(api.app.getHttpServer()).get(`/orders/${order.id}`).expect(200);
    expect(res.body.notifications).toEqual([
      expect.objectContaining({ type: 'order_confirmation', status: 'pending', attempts: 0, recipient: 'alice@example.com' }),
    ]);
  });

  it('sends the confirmation with the order details and marks it sent', async () => {
    const order = await paidOrder();

    expect(await processor.process(job(order.id), { attempt: 1, maxAttempts: 8 })).toEqual({ status: 'sent' });

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'alice@example.com', subject: expect.stringMatching(/^Order #\d+ confirmed$/) });
    expect(mailer.sent[0]!.text).toContain('Oak Writing Desk');
    expect(mailer.sent[0]!.text).toContain('FURNITURE20');
    expect(await notification(order.id)).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
  });

  it('records a transient failure, rethrows for the queue to retry, then succeeds', async () => {
    const order = await paidOrder();
    mailer.failuresLeft = 1;

    await expect(processor.process(job(order.id), { attempt: 1, maxAttempts: 8 })).rejects.toThrow('421');
    expect(await notification(order.id)).toMatchObject({ status: 'pending', attempts: 1, lastError: expect.stringContaining('421') });

    await processor.process(job(order.id), { attempt: 2, maxAttempts: 8 });
    expect(await notification(order.id)).toMatchObject({ status: 'sent', attempts: 2, lastError: null });
    // The email problem never touched the order.
    expect((await api.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe('paid');
  });

  it('marks the notification failed after the last attempt (dead letter)', async () => {
    const order = await paidOrder();
    mailer.failuresLeft = 1;
    await expect(processor.process(job(order.id), { attempt: 8, maxAttempts: 8 })).rejects.toThrow();
    expect((await notification(order.id)).status).toBe('failed');
    expect((await api.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).orderStatus).toBe('confirmed');
  });

  it('does not send the same confirmation twice', async () => {
    const order = await paidOrder();
    await processor.process(job(order.id), { attempt: 1, maxAttempts: 8 });
    expect(await processor.process(job(order.id), { attempt: 1, maxAttempts: 8 })).toEqual({ status: 'skipped', reason: 'already sent' });
    expect(mailer.sent).toHaveLength(1);
  });
});
