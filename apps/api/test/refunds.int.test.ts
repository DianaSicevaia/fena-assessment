import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailNotificationProcessor } from '../src/notifications/email-notification.processor';
import { Mailer, type MailMessage } from '../src/notifications/mailer';
import { OrderExpiryService } from '../src/orders/order-expiry.service';
import { OrdersService } from '../src/orders/orders.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RefundGateway, type RefundRequest, type RefundResult } from '../src/refunds/refund-gateway';
import { RefundReconciler } from '../src/refunds/refund-reconciler';
import { RefundProcessor } from '../src/refunds/refund.processor';
import type { RefundJobData } from '../src/refunds/refunds.service';
import { createOrder, makeDue, pay, sleep, stockOf } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

/** Refund provider double: records calls, fails while `failuresLeft` > 0. */
class FakeRefundGateway extends RefundGateway {
  calls: RefundRequest[] = [];
  failuresLeft = 0;
  async refund(req: RefundRequest): Promise<RefundResult> {
    this.calls.push(req);
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('503 provider unavailable');
    }
    return { providerReference: `ref_${this.calls.length}` };
  }
}

class FakeMailer extends Mailer {
  sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}

let api: TestContext;
let workerModule: TestingModule;
let processor: RefundProcessor;
let emails: EmailNotificationProcessor;
let reconciler: RefundReconciler;
let workerPrisma: PrismaService;
const gateway = new FakeRefundGateway();
const mailer = new FakeMailer();

beforeAll(async () => {
  api = await createTestApp();
  workerModule = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule],
    providers: [
      OrdersService,
      RefundProcessor,
      RefundReconciler,
      EmailNotificationProcessor,
      { provide: RefundGateway, useValue: gateway },
      { provide: Mailer, useValue: mailer },
    ],
  }).compile();
  processor = workerModule.get(RefundProcessor);
  emails = workerModule.get(EmailNotificationProcessor);
  reconciler = workerModule.get(RefundReconciler);
  workerPrisma = workerModule.get(PrismaService);
});

beforeEach(async () => {
  await resetDatabase(api.prisma);
  gateway.calls = [];
  gateway.failuresLeft = 0;
  mailer.sent = [];
  vi.restoreAllMocks();
});

afterAll(async () => {
  await workerModule?.close();
  await api?.app.close();
});

const http = () => request(api.app.getHttpServer());
const requestRefund = (orderId: string) => http().post(`/orders/${orderId}/refund`);
const orderRow = (id: string) => api.prisma.order.findUniqueOrThrow({ where: { id } });
const completedOrders = async () =>
  (await api.prisma.customer.findUniqueOrThrow({ where: { email: 'alice@example.com' } })).completedOrdersCount;

/** A paid order for alice: 2 oak desks with FURNITURE20. */
async function paidOrder() {
  const order = await createOrder(api, { items: [{ productId: 'prod-oak-desk', quantity: 2 }], couponCode: 'FURNITURE20' });
  await pay(api, order.id, 'success').expect(201);
  return order;
}

/** Requests the refund through the API and returns the job the worker would receive. */
async function refundJob(orderId: string): Promise<RefundJobData> {
  await requestRefund(orderId).expect(202);
  const refund = await api.prisma.refund.findUniqueOrThrow({ where: { orderId } });
  return { orderId, refundId: refund.id };
}

const attempt = (n: number, max = 5) => ({ attempt: n, maxAttempts: max });

describe('POST /orders/:id/refund', () => {
  it('accepts the refund of a paid order (202) and hands it to the worker via the outbox', async () => {
    const order = await paidOrder();

    const res = await requestRefund(order.id).expect(202);

    expect(res.body).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'refund_pending',
      availableActions: [],
      refund: { status: 'pending', amountMinor: order.totals.totalMinor, attempts: 0 },
    });
    expect(res.body.events.map((e: { type: string }) => e.type)).toContain('REFUND_REQUESTED');
    const refund = await api.prisma.refund.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(await api.prisma.outboxEvent.findMany({ where: { type: 'RefundRequested' } })).toEqual([
      expect.objectContaining({ aggregateId: order.id, payload: { orderId: order.id, refundId: refund.id } }),
    ]);
  });

  it('is idempotent: repeating the request returns 200 and creates no second refund', async () => {
    const order = await paidOrder();
    await requestRefund(order.id).expect(202);

    const again = await requestRefund(order.id).expect(200);

    expect(again.body.paymentStatus).toBe('refund_pending');
    expect(await api.prisma.outboxEvent.count({ where: { type: 'RefundRequested' } })).toBe(1);
  });

  it('handles a burst of concurrent requests: exactly one refund is started', async () => {
    const order = await paidOrder();

    const responses = await Promise.all(Array.from({ length: 10 }, () => requestRefund(order.id)));

    expect(responses.filter((r) => r.status === 202)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(9);
    expect(await api.prisma.outboxEvent.count({ where: { type: 'RefundRequested' } })).toBe(1);
    expect(await api.prisma.orderEvent.count({ where: { orderId: order.id, type: 'REFUND_REQUESTED' } })).toBe(1);
  });

  it('rejects an order that has not been paid (409 INVALID_STATE)', async () => {
    const order = await createOrder(api);
    const res = await requestRefund(order.id).expect(409);
    expect(res.body.error).toMatchObject({ code: 'INVALID_STATE', details: { paymentStatus: 'pending' } });
  });

  it('rejects an order after a failed payment and an expired order', async () => {
    const declined = await createOrder(api);
    await pay(api, declined.id, 'failure').expect(201);
    await requestRefund(declined.id).expect(409);

    const expired = await createOrder(api);
    await makeDue(api, expired.id);
    expect(await api.app.get(OrderExpiryService).expireDue()).toBe(1);
    expect((await requestRefund(expired.id).expect(409)).body.error.code).toBe('INVALID_STATE');
  });

  it('returns 404 for an unknown order', async () => {
    await requestRefund('00000000-0000-4000-8000-000000000000').expect(404);
    await requestRefund('not-a-uuid').expect(404);
  });
});

describe('refund processor (worker)', () => {
  it('completes the refund: statuses, stock back, counter down, coupon stays used, email queued', async () => {
    const stockBefore = await stockOf(api, 'prod-oak-desk');
    const completedBefore = await completedOrders();
    const order = await paidOrder();
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore - 2);
    expect(await completedOrders()).toBe(completedBefore + 1);
    const job = await refundJob(order.id);

    expect(await processor.process(job, attempt(1))).toEqual({ status: 'refunded' });

    const res = await http().get(`/orders/${order.id}`).expect(200);
    expect(res.body).toMatchObject({
      orderStatus: 'refunded',
      paymentStatus: 'refunded',
      refundedAt: expect.any(String),
      availableActions: [],
      refund: { status: 'succeeded', attempts: 1, providerReference: 'ref_1', lastError: null, completedAt: expect.any(String) },
      notifications: expect.arrayContaining([expect.objectContaining({ type: 'refund_confirmation', status: 'pending' })]),
    });
    expect(res.body.events.map((e: { type: string }) => e.type)).toEqual(
      expect.arrayContaining(['REFUND_REQUESTED', 'REFUND_SUCCEEDED']),
    );
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore);
    expect(await completedOrders()).toBe(completedBefore);
    // Single-use coupon is not reinstated by a refund (docs/01 A9).
    expect(await api.prisma.discountCoupon.findFirstOrThrow({ where: { code: 'FURNITURE20' } })).toMatchObject({
      redeemedByOrderId: order.id,
    });
    expect(await api.prisma.outboxEvent.count({ where: { type: 'OrderRefunded', aggregateId: order.id } })).toBe(1);
    // The provider gets the full amount and an idempotency key.
    expect(gateway.calls).toEqual([
      expect.objectContaining({ orderId: order.id, amountMinor: order.totals.totalMinor, idempotencyKey: expect.stringContaining(job.refundId) }),
    ]);
  });

  it('ignores a duplicate job after success: no second provider call, stock released once', async () => {
    const stockBefore = await stockOf(api, 'prod-oak-desk');
    const order = await paidOrder();
    const job = await refundJob(order.id);
    await processor.process(job, attempt(1));

    expect(await processor.process(job, attempt(1))).toEqual({ status: 'skipped', reason: 'refund is already succeeded' });

    expect(gateway.calls).toHaveLength(1);
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore);
  });

  it('applies the result once when two workers process the same job concurrently', async () => {
    const stockBefore = await stockOf(api, 'prod-oak-desk');
    const completedBefore = await completedOrders();
    const order = await paidOrder();
    const job = await refundJob(order.id);

    const results = await Promise.all([processor.process(job, attempt(1)), processor.process(job, attempt(1))]);

    expect(results.filter((r) => r.status === 'refunded')).toHaveLength(1);
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore);
    expect(await completedOrders()).toBe(completedBefore);
    expect(await api.prisma.orderEvent.count({ where: { orderId: order.id, type: 'REFUND_SUCCEEDED' } })).toBe(1);
    expect(await api.prisma.emailNotification.count({ where: { orderId: order.id, type: 'refund_confirmation' } })).toBe(1);
  });

  it('records a transient provider failure, rethrows for a retry, then succeeds', async () => {
    const order = await paidOrder();
    const job = await refundJob(order.id);
    gateway.failuresLeft = 1;

    await expect(processor.process(job, attempt(1))).rejects.toThrow('503');
    expect(await api.prisma.refund.findUniqueOrThrow({ where: { id: job.refundId } })).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: expect.stringContaining('503'),
    });
    expect((await orderRow(order.id)).paymentStatus).toBe('refund_pending');

    await processor.process(job, attempt(2));
    expect(await api.prisma.refund.findUniqueOrThrow({ where: { id: job.refundId } })).toMatchObject({
      status: 'succeeded',
      attempts: 2,
      lastError: null,
    });
    // Same request → same provider idempotency key on every retry.
    expect(new Set(gateway.calls.map((c) => c.idempotencyKey)).size).toBe(1);
  });

  it('after the last attempt: refund failed, order paid again, nothing released; can be requested again', async () => {
    const stockBefore = await stockOf(api, 'prod-oak-desk');
    const order = await paidOrder();
    const completedAfterPayment = await completedOrders();
    const job = await refundJob(order.id);
    gateway.failuresLeft = 1;

    await expect(processor.process(job, attempt(5))).rejects.toThrow();

    const failed = await http().get(`/orders/${order.id}`).expect(200);
    expect(failed.body).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      availableActions: ['refund'],
      refund: { status: 'failed', attempts: 1, lastError: expect.stringContaining('503') },
    });
    expect(failed.body.events.map((e: { type: string }) => e.type)).toContain('REFUND_FAILED');
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore - 2);
    expect(await completedOrders()).toBe(completedAfterPayment);

    // The customer asks again: same refund row is reset, a new job is published.
    const again = await requestRefund(order.id).expect(202);
    expect(again.body.refund).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    const refunds = await api.prisma.refund.findMany({ where: { orderId: order.id } });
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.id).toBe(job.refundId);
    expect(await api.prisma.outboxEvent.count({ where: { type: 'RefundRequested' } })).toBe(2);

    await processor.process(job, attempt(1));
    expect((await orderRow(order.id)).paymentStatus).toBe('refunded');
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore);
    // A new request uses a new provider idempotency key.
    expect(new Set(gateway.calls.map((c) => c.idempotencyKey)).size).toBe(2);
  });

  it('sends the refund confirmation email', async () => {
    const order = await paidOrder();
    await processor.process(await refundJob(order.id), attempt(1));

    expect(await emails.process({ orderId: order.id, type: 'refund_confirmation' }, attempt(1, 8))).toEqual({ status: 'sent' });

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'alice@example.com', subject: expect.stringMatching(/^Refund for order #\d+ completed$/) });
    expect(mailer.sent[0]!.text).toContain('2 × Oak Writing Desk');
  });
});

describe('stuck refunds', () => {
  /** Moves a pending refund (and its outbox event) 11 minutes into the past. */
  async function makeStale(orderId: string) {
    await api.prisma.$executeRaw`UPDATE refunds SET requested_at = now() - interval '11 minutes' WHERE order_id = ${orderId}::uuid`;
    await api.prisma.$executeRaw`UPDATE outbox_events SET created_at = now() - interval '11 minutes' WHERE aggregate_id = ${orderId}::uuid`;
  }

  it('never marks a refund failed when the provider succeeded but recording failed', async () => {
    const order = await paidOrder();
    const job = await refundJob(order.id);
    vi.spyOn(workerPrisma, '$transaction').mockRejectedValueOnce(new Error('connection lost'));

    await expect(processor.process(job, attempt(5))).rejects.toThrow('connection lost');

    // Failing it would let the customer request (and receive) a second refund.
    expect(await api.prisma.refund.findUniqueOrThrow({ where: { id: job.refundId } })).toMatchObject({
      status: 'pending',
      lastError: expect.stringContaining('Refunded by the provider, recording failed'),
    });
    expect((await orderRow(order.id)).paymentStatus).toBe('refund_pending');
    await requestRefund(order.id).expect(200);
  });

  it('re-queues a stuck refund, which then completes with the same provider key', async () => {
    const stockBefore = await stockOf(api, 'prod-oak-desk');
    const order = await paidOrder();
    const job = await refundJob(order.id);
    vi.spyOn(workerPrisma, '$transaction').mockRejectedValueOnce(new Error('connection lost'));
    await expect(processor.process(job, attempt(5))).rejects.toThrow();

    expect(await reconciler.requeueStale()).toBe(0); // not stale after the default 10 min
    // A short threshold instead of moving requested_at, which is part of the provider key.
    const quick = new RefundReconciler(workerPrisma, { get: () => 300 } as unknown as ConfigService);
    await sleep(350);
    expect(await quick.requeueStale()).toBe(1);
    expect(await quick.requeueStale()).toBe(0); // once per interval

    const requeued = await api.prisma.outboxEvent.findFirstOrThrow({
      where: { type: 'RefundRequested', publishedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    expect(requeued.payload).toEqual(job);

    await processor.process(requeued.payload as unknown as RefundJobData, attempt(1));
    expect((await orderRow(order.id)).paymentStatus).toBe('refunded');
    expect(await stockOf(api, 'prod-oak-desk')).toBe(stockBefore);
    expect(new Set(gateway.calls.map((c) => c.idempotencyKey)).size).toBe(1);
  });

  it('leaves settled refunds alone', async () => {
    const order = await paidOrder();
    await processor.process(await refundJob(order.id), attempt(1));
    await makeStale(order.id);
    expect(await reconciler.requeueStale()).toBe(0);
  });
});
