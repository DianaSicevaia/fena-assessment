import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOrder, makeDue, pay } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});
beforeEach(async () => {
  await resetDatabase(ctx.prisma);
});
afterAll(async () => {
  await ctx?.app.close();
});

const customer = (id: string) => ctx.prisma.customer.findUniqueOrThrow({ where: { id } });

describe('POST /orders/:id/payments — success', () => {
  it('confirms the order and applies every side effect in one go', async () => {
    const order = await createOrder(ctx, {
      items: [{ productId: 'prod-oak-desk', quantity: 1 }],
      couponCode: 'FURNITURE20',
    });

    const res = await pay(ctx, order.id, 'success').expect(201);

    expect(res.body).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      availableActions: ['refund'],
    });
    expect(res.body.paidAt).not.toBeNull();
    expect(res.body.paymentAttempts).toHaveLength(1);
    expect(res.body.paymentAttempts[0]).toMatchObject({ outcome: 'succeeded', amountMinor: order.totals.totalMinor });
    expect(res.body.events.map((e: { type: string }) => e.type)).toEqual(['ORDER_CREATED', 'PAYMENT_SUCCEEDED']);

    // Coupon moves from reserved to redeemed.
    const coupon = await ctx.prisma.discountCoupon.findUniqueOrThrow({
      where: { customerId_code: { customerId: 'cust-alice', code: 'FURNITURE20' } },
    });
    expect(coupon).toMatchObject({ reservedByOrderId: null, redeemedByOrderId: order.id });
    expect(coupon.redeemedAt).not.toBeNull();

    expect((await customer('cust-alice')).completedOrdersCount).toBe(1);

    // Confirmation email intent is in the outbox, committed with the payment.
    const outbox = await ctx.prisma.outboxEvent.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ type: 'OrderPaid', aggregateId: order.id, publishedAt: null });
  });

  it('lets the customer retry after a declined payment', async () => {
    const order = await createOrder(ctx);

    const declined = await pay(ctx, order.id, 'failure').expect(201);
    expect(declined.body).toMatchObject({
      orderStatus: 'pending_payment',
      paymentStatus: 'failed',
      availableActions: ['pay'],
    });
    expect(declined.body.paymentAttempts[0]).toMatchObject({ outcome: 'failed', failureReason: 'card_declined' });
    expect(await ctx.prisma.outboxEvent.count()).toBe(0);

    const paid = await pay(ctx, order.id, 'success').expect(201);
    expect(paid.body.paymentStatus).toBe('paid');
    expect(paid.body.paymentAttempts.map((a: { outcome: string }) => a.outcome)).toEqual(['succeeded', 'failed']);
  });

  it('accepts payment for a zero-total order (100% coupon)', async () => {
    const order = await createOrder(ctx, { email: 'ciara@example.com', couponCode: 'FREEBIE100' });
    const res = await pay(ctx, order.id, 'success').expect(201);
    expect(res.body).toMatchObject({ paymentStatus: 'paid', totals: { totalMinor: 0 } });
  });
});

describe('POST /orders/:id/payments — rejections', () => {
  it('refuses to pay an order twice', async () => {
    const order = await createOrder(ctx);
    await pay(ctx, order.id, 'success').expect(201);

    const res = await pay(ctx, order.id, 'success').expect(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
    expect(await ctx.prisma.paymentAttempt.count()).toBe(1);
  });

  it('refuses payment once the window has elapsed, even before the sweeper has run', async () => {
    const order = await createOrder(ctx);
    await makeDue(ctx, order.id);

    for (const outcome of ['success', 'failure'] as const) {
      const res = await pay(ctx, order.id, outcome).expect(409);
      expect(res.body.error.code).toBe('ORDER_EXPIRED');
    }
    const stored = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored.paymentStatus).toBe('pending'); // the sweeper, not the API, marks it expired
    expect(await ctx.prisma.paymentAttempt.count()).toBe(0);
  });

  it('hides the pay action once the window has elapsed', async () => {
    const order = await createOrder(ctx);
    await makeDue(ctx, order.id);
    const res = await request(ctx.app.getHttpServer()).get(`/orders/${order.id}`).expect(200);
    expect(res.body.availableActions).toEqual([]);
  });

  it('validates the outcome and the order id', async () => {
    const order = await createOrder(ctx);
    expect((await request(ctx.app.getHttpServer()).post(`/orders/${order.id}/payments`).send({ outcome: 'maybe' })).status).toBe(400);
    expect((await pay(ctx, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await pay(ctx, 'nope')).status).toBe(404);
  });
});

describe('POST /orders/:id/payments — concurrency and idempotency', () => {
  it('charges once when "Pay" is double-clicked', async () => {
    const order = await createOrder(ctx);
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(ctx, order.id, 'success')));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await ctx.prisma.paymentAttempt.count()).toBe(1);
    expect(await ctx.prisma.outboxEvent.count()).toBe(1);
    expect((await customer('cust-alice')).completedOrdersCount).toBe(1);
  });

  it('replays the original result for a repeated Idempotency-Key', async () => {
    const order = await createOrder(ctx);
    const first = await pay(ctx, order.id, 'failure', 'pay-key-0001').expect(201);
    const replay = await pay(ctx, order.id, 'failure', 'pay-key-0001').expect(200);

    expect(replay.body.paymentStatus).toBe(first.body.paymentStatus);
    expect(await ctx.prisma.paymentAttempt.count()).toBe(1);
  });

  it('refuses an Idempotency-Key already used for another order', async () => {
    const a = await createOrder(ctx);
    const b = await createOrder(ctx, { email: 'emma@example.com' });
    await pay(ctx, a.id, 'failure', 'pay-key-shared').expect(201);
    const res = await pay(ctx, b.id, 'failure', 'pay-key-shared').expect(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});
