import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderExpiryService } from '../src/orders/order-expiry.service';
import { createOrder, makeDue, pay, sleep, stockOf } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

let ctx: TestContext;
let expiry: OrderExpiryService;

beforeAll(async () => {
  ctx = await createTestApp();
  expiry = ctx.app.get(OrderExpiryService);
});
beforeEach(async () => {
  await resetDatabase(ctx.prisma);
});
afterAll(async () => {
  await ctx?.app.close();
});

const orderRow = (id: string) => ctx.prisma.order.findUniqueOrThrow({ where: { id } });
const couponRow = (customerId: string, code: string) =>
  ctx.prisma.discountCoupon.findUniqueOrThrow({ where: { customerId_code: { customerId, code } } });

describe('OrderExpiryService.expireDue', () => {
  it('leaves orders inside their payment window untouched', async () => {
    const order = await createOrder(ctx);
    expect(await expiry.expireDue()).toBe(0);
    expect((await orderRow(order.id)).paymentStatus).toBe('pending');
  });

  it('expires a due order and releases everything it reserved', async () => {
    const order = await createOrder(ctx, {
      items: [
        { productId: 'prod-oak-desk', quantity: 2 },
        { productId: 'prod-walnut-bookshelf', quantity: 3 }, // backorder → stock −3
      ],
      couponCode: 'WELCOME10',
    });
    expect(await stockOf(ctx, 'prod-oak-desk')).toBe(10);
    expect(await stockOf(ctx, 'prod-walnut-bookshelf')).toBe(-3);
    await makeDue(ctx, order.id);

    expect(await expiry.expireDue()).toBe(1);

    const stored = await orderRow(order.id);
    expect(stored).toMatchObject({ orderStatus: 'cancelled', paymentStatus: 'expired', version: 1 });
    expect(stored.expiredAt).not.toBeNull();
    expect(await stockOf(ctx, 'prod-oak-desk')).toBe(12);
    expect(await stockOf(ctx, 'prod-walnut-bookshelf')).toBe(0);
    expect((await couponRow('cust-alice', 'WELCOME10')).reservedByOrderId).toBeNull();
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: 'cust-alice' } })).abandonedOrdersCount).toBe(1);

    const events = await ctx.prisma.orderEvent.findMany({ where: { orderId: order.id }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual([
      ['ORDER_CREATED', null, 'pending'],
      ['EXPIRED', 'pending', 'expired'],
    ]);
  });

  it('makes a released coupon usable again', async () => {
    const first = await createOrder(ctx, { couponCode: 'WELCOME10' });
    await makeDue(ctx, first.id);
    await expiry.expireDue();

    const second = await createOrder(ctx, { couponCode: 'WELCOME10' });
    expect((await couponRow('cust-alice', 'WELCOME10')).reservedByOrderId).toBe(second.id);
  });

  it('expires orders whose last payment attempt failed, but never paid orders', async () => {
    const failed = await createOrder(ctx);
    await pay(ctx, failed.id, 'failure').expect(201);
    const paid = await createOrder(ctx, { email: 'emma@example.com' });
    await pay(ctx, paid.id, 'success').expect(201);
    await makeDue(ctx, failed.id);
    await makeDue(ctx, paid.id);

    expect(await expiry.expireDue()).toBe(1);
    expect((await orderRow(failed.id)).paymentStatus).toBe('expired');
    expect((await orderRow(paid.id)).paymentStatus).toBe('paid');
  });

  it('is idempotent: a second run finds nothing to do', async () => {
    const order = await createOrder(ctx);
    await makeDue(ctx, order.id);
    expect(await expiry.expireDue()).toBe(1);
    expect(await expiry.expireDue()).toBe(0);
    expect(await stockOf(ctx, 'prod-scented-candle')).toBe(60); // released exactly once
  });

  it('processes a backlog in batches (e.g. after a worker outage)', async () => {
    const emails = ['alice', 'brian', 'ciara', 'david', 'emma'].map((n) => `${n}@example.com`);
    const ids: string[] = [];
    for (const email of emails) {
      const productId = email.startsWith('brian') ? 'prod-linen-cushion' : 'prod-scented-candle';
      ids.push((await createOrder(ctx, { email, items: [{ productId, quantity: 1 }] })).id);
    }
    for (const id of ids) await makeDue(ctx, id);

    expect(await expiry.expireDue(2)).toBe(5);
    const statuses = await ctx.prisma.order.findMany({ select: { paymentStatus: true } });
    expect(statuses.every((s) => s.paymentStatus === 'expired')).toBe(true);
  });

  it('skips an order locked by an in-flight payment and picks it up on the next run', async () => {
    const order = await createOrder(ctx);
    await makeDue(ctx, order.id);

    let release!: () => void;
    let locked!: () => void;
    const lockAcquired = new Promise<void>((r) => (locked = r));
    const holder = ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id}::uuid FOR UPDATE`;
        locked();
        await new Promise<void>((r) => (release = r));
      },
      { timeout: 10_000 },
    );
    await lockAcquired;

    expect(await expiry.expireDue()).toBe(0); // SKIP LOCKED: no waiting, no double processing

    release();
    await holder;
    expect(await expiry.expireDue()).toBe(1);
  });
});

describe('payment vs. expiry race at the 10-minute boundary', () => {
  it('always ends in exactly one consistent outcome', async () => {
    const ROUNDS = 12;
    const initialStock = await stockOf(ctx, 'prod-scented-candle');
    const ids: string[] = [];

    for (let i = 0; i < ROUNDS; i++) {
      const order = await createOrder(ctx);
      ids.push(order.id);
      // Window closes ~100 ms from now; payment and sweeper both fire around that moment.
      await ctx.prisma.$executeRaw`UPDATE orders SET expires_at = now() + interval '100 milliseconds' WHERE id = ${order.id}::uuid`;

      const sweeper = (async () => {
        for (let t = 0; t < 12; t++) {
          await expiry.expireDue();
          await sleep(15);
        }
      })();
      const payment = (async () => {
        await sleep(60 + ((i * 17) % 80)); // spread attempts across the boundary
        return pay(ctx, order.id, 'success');
      })();
      const [, res] = await Promise.all([sweeper, payment]);
      expect([201, 409]).toContain(res.status);
    }
    await sleep(150);
    await expiry.expireDue();

    const orders = await ctx.prisma.order.findMany({ where: { id: { in: ids } }, include: { paymentAttempts: true } });
    const paid = orders.filter((o) => o.paymentStatus === 'paid');
    const expired = orders.filter((o) => o.paymentStatus === 'expired');

    expect(paid.length + expired.length).toBe(ROUNDS);
    for (const o of paid) {
      expect(o.orderStatus).toBe('confirmed');
      expect(o.paymentAttempts.filter((a) => a.outcome === 'succeeded')).toHaveLength(1);
      // A payment that claimed the order inside the window may be confirmed a moment after
      // it (the sweeper waits for it); here the provider answers instantly.
      expect(o.paidAt!.getTime()).toBeLessThan(o.expiresAt.getTime() + 1_000);
      expect(o.expiredAt).toBeNull();
    }
    for (const o of expired) {
      expect(o.orderStatus).toBe('cancelled');
      expect(o.paymentAttempts).toHaveLength(0);
      expect(o.paidAt).toBeNull();
    }
    // Stock was released exactly for the expired orders, never for paid ones.
    expect(await stockOf(ctx, 'prod-scented-candle')).toBe(initialStock - paid.length);
    expect(await ctx.prisma.outboxEvent.count()).toBe(paid.length);
    const alice = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: 'cust-alice' } });
    expect(alice.completedOrdersCount).toBe(paid.length);
    expect(alice.abandonedOrdersCount).toBe(expired.length);
  });
});
