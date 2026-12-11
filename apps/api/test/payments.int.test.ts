import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderExpiryService } from '../src/orders/order-expiry.service';
import { PaymentGateway, type ChargeRequest, type ChargeResult } from '../src/payments/payment-gateway';
import { createOrder, makeDue, pay, sleep } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

let ctx: TestContext;
let gateway: PaymentGateway;

beforeAll(async () => {
  ctx = await createTestApp();
  gateway = ctx.app.get(PaymentGateway);
});
beforeEach(async () => {
  vi.restoreAllMocks();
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

  it('judges the window by the time the payment gets the lock, not when its transaction started', async () => {
    const order = await createOrder(ctx);
    // Open for another 300 ms, but another request holds the row lock for 700 ms.
    await ctx.prisma.$executeRaw`UPDATE orders SET expires_at = now() + interval '300 milliseconds' WHERE id = ${order.id}::uuid`;
    const holder = ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id}::uuid FOR UPDATE`;
        await sleep(700);
      },
      { timeout: 5_000 },
    );
    await sleep(50);

    const res = await pay(ctx, order.id, 'success'); // passes the pre-check, then waits for the lock
    await holder;

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ORDER_EXPIRED');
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
    const charge = vi.spyOn(gateway, 'charge');
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(ctx, order.id, 'success')));

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    // Losers stop before the provider: "in progress" while the winner is charging, or "already paid".
    for (const r of results.filter((x) => x.status === 409)) expect(['PAYMENT_IN_PROGRESS', 'INVALID_STATE']).toContain(r.body.error.code);
    expect(charge).toHaveBeenCalledTimes(1);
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

describe('POST /orders/:id/payments — one attempt at a time', () => {
  /** Makes the provider take `ms` before answering, like a slow card network. */
  const slowProvider = (ms: number) => {
    const original = gateway.charge.bind(gateway);
    return vi.spyOn(gateway, 'charge').mockImplementation(async (req: ChargeRequest): Promise<ChargeResult> => {
      await sleep(ms);
      return original(req);
    });
  };

  it('sends only one of two simultaneous attempts (different Idempotency-Keys) to the provider', async () => {
    const order = await createOrder(ctx);
    const charge = slowProvider(300);

    const [a, b] = await Promise.all([pay(ctx, order.id, 'success', 'tab-a-key-0001'), sleep(50).then(() => pay(ctx, order.id, 'success', 'tab-b-key-0001'))]);

    expect(a.status).toBe(201);
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('PAYMENT_IN_PROGRESS');
    expect(charge).toHaveBeenCalledTimes(1);
    expect(await ctx.prisma.paymentAttempt.count()).toBe(1);
  });

  it('gives the provider an idempotency key per attempt and clears the claim afterwards', async () => {
    const order = await createOrder(ctx);
    const charge = vi.spyOn(gateway, 'charge');
    await pay(ctx, order.id, 'failure').expect(201);
    await pay(ctx, order.id, 'success').expect(201);

    const keys = charge.mock.calls.map(([req]) => req.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    const stored = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored).toMatchObject({ paymentClaimId: null, paymentClaimExpiresAt: null });
  });

  it('shows the order as being paid while an attempt holds it; a lapsed claim blocks nothing', async () => {
    const order = await createOrder(ctx);
    await ctx.prisma.$executeRaw`
      UPDATE orders SET payment_claim_id = gen_random_uuid(), payment_claim_expires_at = now() + interval '20 seconds'
       WHERE id = ${order.id}::uuid`;

    const detail = await request(ctx.app.getHttpServer()).get(`/orders/${order.id}`).expect(200);
    expect(detail.body).toMatchObject({ paymentInProgress: true, availableActions: [] });
    const blocked = await pay(ctx, order.id, 'success').expect(409);
    expect(blocked.body.error).toMatchObject({ code: 'PAYMENT_IN_PROGRESS', details: { retryAfterSeconds: expect.any(Number) } });

    // The process holding it died: once the claim lapses the customer can pay again.
    await ctx.prisma.$executeRaw`UPDATE orders SET payment_claim_expires_at = now() - interval '1 second' WHERE id = ${order.id}::uuid`;
    const res = await pay(ctx, order.id, 'success').expect(201);
    expect(res.body).toMatchObject({ paymentStatus: 'paid', paymentInProgress: false });
  });

  it('records a payment started inside the window even if the provider answers after it; the sweeper waits', async () => {
    const expiry = ctx.app.get(OrderExpiryService);
    const order = await createOrder(ctx);
    await ctx.prisma.$executeRaw`UPDATE orders SET expires_at = now() + interval '200 milliseconds' WHERE id = ${order.id}::uuid`;
    slowProvider(600);

    const payment = pay(ctx, order.id, 'success').then((r) => r); // supertest sends on then()
    await sleep(400); // the window has closed, the provider has not answered yet
    expect(await expiry.expireDue()).toBe(0);

    const res = await payment;
    expect(res.status).toBe(201);
    expect(res.body.paymentStatus).toBe('paid');
    expect(await expiry.expireDue()).toBe(0);
  });

  it('frees the order at once when the provider gives no answer', async () => {
    const order = await createOrder(ctx);
    vi.spyOn(gateway, 'charge').mockRejectedValueOnce(new Error('provider timeout'));

    await pay(ctx, order.id, 'success').expect(500);

    const stored = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored).toMatchObject({ paymentStatus: 'pending', paymentClaimId: null });
    await pay(ctx, order.id, 'success').expect(201);
  });

  it('does not apply a result whose claim was lost meanwhile (lapsed, then the order expired)', async () => {
    const order = await createOrder(ctx);
    const original = gateway.charge.bind(gateway);
    vi.spyOn(gateway, 'charge').mockImplementation(async (req) => {
      // While the provider is busy the claim lapses and the sweeper expires the order.
      await ctx.prisma.$executeRaw`UPDATE orders SET expires_at = now() - interval '1 second', created_at = now() - interval '11 minutes', payment_claim_expires_at = now() - interval '1 second' WHERE id = ${order.id}::uuid`;
      await ctx.app.get(OrderExpiryService).expireDue();
      return original(req);
    });

    const res = await pay(ctx, order.id, 'success').expect(409);

    expect(res.body.error.code).toBe('ORDER_EXPIRED');
    expect(await ctx.prisma.paymentAttempt.count()).toBe(0);
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe('expired');
  });
});
