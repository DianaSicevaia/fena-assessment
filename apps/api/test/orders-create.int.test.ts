import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { compareLockOrder } from '../src/orders/stock';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

let ctx: TestContext;
const http = () => request(ctx.app.getHttpServer());

const stockOf = async (id: string) => (await ctx.prisma.product.findUniqueOrThrow({ where: { id } })).inStock;
const coupon = (customerId: string, code: string) =>
  ctx.prisma.discountCoupon.findUniqueOrThrow({ where: { customerId_code: { customerId, code } } });

beforeAll(async () => {
  ctx = await createTestApp();
});
beforeEach(async () => {
  await resetDatabase(ctx.prisma);
});
afterAll(async () => {
  await ctx?.app.close();
});

describe('POST /orders — happy path', () => {
  const body = {
    email: 'alice@example.com',
    items: [
      { productId: 'prod-oak-desk', quantity: 1 },
      { productId: 'prod-headphones', quantity: 2 },
    ],
    couponCode: 'FURNITURE20',
  };

  it('creates a priced order, reserves stock and coupon, and starts the payment window', async () => {
    const res = await http().post('/orders').send(body).expect(201);
    const order = res.body;

    expect(order).toMatchObject({
      orderStatus: 'pending_payment',
      paymentStatus: 'pending',
      currency: 'GBP',
      deliveryCountry: 'GB',
      vatRateBp: 2000,
      coupon: { code: 'FURNITURE20', percentageBp: 2000, category: 'furniture' },
      availableActions: ['pay'],
    });
    // desk 349.00 −20% = 279.20 + VAT 55.84; headphones 2×249.99 = 499.98 + VAT 100.00 (99.996 rounded)
    expect(order.totals).toEqual({
      subtotalMinor: 84898,
      discountMinor: 6980,
      netMinor: 77918,
      vatMinor: 15584,
      totalMinor: 93502,
    });
    expect(new Date(order.expiresAt).getTime() - new Date(order.createdAt).getTime()).toBe(10 * 60 * 1000);
    expect(order.events.map((e: { type: string }) => e.type)).toEqual(['ORDER_CREATED']);

    expect(await stockOf('prod-oak-desk')).toBe(11);
    expect(await stockOf('prod-headphones')).toBe(38);
    expect((await coupon('cust-alice', 'FURNITURE20')).reservedByOrderId).toBe(order.id);
  });

  it('quote returns the same calculation without any side effects', async () => {
    const quote = await http().post('/orders/quote').send(body).expect(200);
    expect(quote.body.totals.totalMinor).toBe(93502);

    expect(await stockOf('prod-oak-desk')).toBe(12);
    expect((await coupon('cust-alice', 'FURNITURE20')).reservedByOrderId).toBeNull();
    expect(await ctx.prisma.order.count()).toBe(0);

    const created = await http().post('/orders').send(body).expect(201);
    expect(created.body.totals).toEqual(quote.body.totals);
  });

  it('matches the email case-insensitively and ignores surrounding spaces', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: '  ALICE@Example.COM ', items: [{ productId: 'prod-scented-candle', quantity: 1 }] })
      .expect(201);
    expect(res.body.customer.email).toBe('alice@example.com');
  });

  it('takes VAT from the delivery country and prices from the order currency (IE customer paying GBP)', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'ciara@example.com', items: [{ productId: 'prod-ultrabook', quantity: 1 }] })
      .expect(201);
    expect(res.body).toMatchObject({ currency: 'GBP', deliveryCountry: 'IE', vatRateBp: 2300 });
    expect(res.body.totals).toMatchObject({ netMinor: 109900, vatMinor: 25277, totalMinor: 135177 });
  });

  it('merges duplicate product lines', async () => {
    const res = await http()
      .post('/orders')
      .send({
        email: 'emma@example.com',
        items: [
          { productId: 'prod-office-chair', quantity: 2 },
          { productId: 'prod-office-chair', quantity: 3 },
        ],
      })
      .expect(201);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(5);
    expect(await stockOf('prod-office-chair')).toBe(20);
  });

  it('allows ordering a backorderable product beyond stock (stock goes negative)', async () => {
    await http()
      .post('/orders')
      .send({ email: 'emma@example.com', items: [{ productId: 'prod-walnut-bookshelf', quantity: 3 }] })
      .expect(201);
    expect(await stockOf('prod-walnut-bookshelf')).toBe(-3);
  });

  it('accepts a 100% coupon (zero total, still awaiting payment)', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'ciara@example.com', items: [{ productId: 'prod-oak-desk', quantity: 1 }], couponCode: 'freebie100' })
      .expect(201);
    expect(res.body.totals.totalMinor).toBe(0);
    expect(res.body.paymentStatus).toBe('pending');
  });
});

describe('POST /orders — rejections leave no trace', () => {
  async function expectNothingChanged() {
    expect(await ctx.prisma.order.count()).toBe(0);
    expect(await stockOf('prod-oak-desk')).toBe(12);
  }

  it('rejects an unknown email', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'nobody@example.com', items: [{ productId: 'prod-oak-desk', quantity: 1 }] })
      .expect(404);
    expect(res.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    await expectNothingChanged();
  });

  it('rejects a product not sold in the customer currency', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'brian@example.com', items: [{ productId: 'prod-smart-plug-uk', quantity: 1 }] })
      .expect(422);
    expect(res.body.error).toMatchObject({
      code: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
      details: { currency: 'EUR', productIds: ['prod-smart-plug-uk'] },
    });
  });

  it('rejects an unknown product', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'alice@example.com', items: [{ productId: 'prod-does-not-exist', quantity: 1 }] })
      .expect(404);
    expect(res.body.error.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('rejects the whole order when one line is short, without touching other lines', async () => {
    const res = await http()
      .post('/orders')
      .send({
        email: 'alice@example.com',
        items: [
          { productId: 'prod-oak-desk', quantity: 1 },
          { productId: 'prod-4k-monitor', quantity: 3 },
        ],
      })
      .expect(409);
    expect(res.body.error).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { items: [{ productId: 'prod-4k-monitor', requested: 3, available: 2 }] },
    });
    await expectNothingChanged();
    expect(await stockOf('prod-4k-monitor')).toBe(2);
  });

  it('rejects an out-of-stock product that is not backorderable', async () => {
    const res = await http()
      .post('/orders')
      .send({ email: 'alice@example.com', items: [{ productId: 'prod-three-seat-sofa', quantity: 1 }] })
      .expect(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it.each([
    ['empty items', { email: 'alice@example.com', items: [] }],
    ['zero quantity', { email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 0 }] }],
    ['fractional quantity', { email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 1.5 }] }],
    ['invalid email', { email: 'not-an-email', items: [{ productId: 'prod-oak-desk', quantity: 1 }] }],
    [
      'merged quantity over the limit',
      {
        email: 'alice@example.com',
        items: [
          { productId: 'prod-oak-desk', quantity: 60 },
          { productId: 'prod-oak-desk', quantity: 60 },
        ],
      },
    ],
  ])('rejects %s with 400', async (_name, body) => {
    const res = await http().post('/orders').send(body).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    await expectNothingChanged();
  });
});

describe('POST /orders — coupons', () => {
  const order = (email: string, couponCode: string, productId = 'prod-oak-desk') =>
    http().post('/orders').send({ email, items: [{ productId, quantity: 1 }], couponCode });

  it.each([
    ['an expired coupon', 'alice@example.com', 'SPRING15', 'prod-oak-desk', 'COUPON_EXPIRED'],
    ["another customer's coupon", 'alice@example.com', 'TECH15', 'prod-ultrabook', 'COUPON_NOT_FOUND'],
    ['a non-existent code', 'alice@example.com', 'NOPE', 'prod-oak-desk', 'COUPON_NOT_FOUND'],
    ['a category coupon with no matching line', 'alice@example.com', 'FURNITURE20', 'prod-ultrabook', 'COUPON_NOT_APPLICABLE'],
  ])('rejects %s', async (_name, email, code, productId, expectedCode) => {
    const res = await order(email, code, productId).expect(422);
    expect(res.body.error.code).toBe(expectedCode);
    expect(await ctx.prisma.order.count()).toBe(0);
  });

  it('matches the code case-insensitively', async () => {
    const res = await order('alice@example.com', 'welcome10').expect(201);
    expect(res.body.coupon.code).toBe('WELCOME10');
  });

  it('is single-use: a reserved coupon cannot be applied to a second order', async () => {
    await order('alice@example.com', 'WELCOME10').expect(201);
    const res = await order('alice@example.com', 'WELCOME10').expect(422);
    expect(res.body.error.code).toBe('COUPON_ALREADY_USED');
  });
});

describe('POST /orders — idempotency', () => {
  const body = { email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 2 }] };

  it('returns the original order for a repeated Idempotency-Key and reserves stock once', async () => {
    const first = await http().post('/orders').set('Idempotency-Key', 'key-123456').send(body).expect(201);
    const second = await http().post('/orders').set('Idempotency-Key', 'key-123456').send(body).expect(200);
    expect(second.body.id).toBe(first.body.id);
    expect(await ctx.prisma.order.count()).toBe(1);
    expect(await stockOf('prod-oak-desk')).toBe(10);
  });

  it('handles the same key sent concurrently', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => http().post('/orders').set('Idempotency-Key', 'key-concurrent').send(body)),
    );
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await stockOf('prod-oak-desk')).toBe(10);
  });

  it('refuses to reuse a key for a different customer', async () => {
    await http().post('/orders').set('Idempotency-Key', 'key-abcdefgh').send(body).expect(201);
    const res = await http()
      .post('/orders')
      .set('Idempotency-Key', 'key-abcdefgh')
      .send({ ...body, email: 'emma@example.com' })
      .expect(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('POST /orders — concurrency', () => {
  it('sells the last unit exactly once when customers race for it', async () => {
    const emails = ['alice', 'brian', 'ciara', 'david', 'emma'].map((n) => `${n}@example.com`);
    const results = await Promise.all(
      emails.map((email) => http().post('/orders').send({ email, items: [{ productId: 'prod-desk-lamp', quantity: 1 }] })),
    );

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await stockOf('prod-desk-lamp')).toBe(0);
    expect(await ctx.prisma.order.count()).toBe(1);
  });

  it('applies a single-use coupon to only one of several concurrent orders', async () => {
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        http()
          .post('/orders')
          .send({ email: 'alice@example.com', items: [{ productId: 'prod-scented-candle', quantity: 1 }], couponCode: 'WELCOME10' }),
      ),
    );

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'COUPON_ALREADY_USED')).toBe(true);
    // Losing transactions rolled back their stock reservations too.
    expect(await stockOf('prod-scented-candle')).toBe(59);
  });
});

describe('GET /orders', () => {
  it('returns order details by id and 404 for unknown or malformed ids', async () => {
    const created = await http()
      .post('/orders')
      .send({ email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 1 }] })
      .expect(201);

    const res = await http().get(`/orders/${created.body.id}`).expect(200);
    expect(res.body).toEqual(created.body);

    await http().get('/orders/00000000-0000-4000-8000-000000000000').expect(404);
    await http().get('/orders/not-a-uuid').expect(404);
  });

  it('lists orders newest first, filtered by email, with cursor pagination', async () => {
    for (const email of ['alice@example.com', 'emma@example.com', 'alice@example.com', 'alice@example.com']) {
      await http().post('/orders').send({ email, items: [{ productId: 'prod-scented-candle', quantity: 1 }] }).expect(201);
    }

    const page1 = await http().get('/orders').query({ email: 'alice@example.com', limit: 2 }).expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data[0].orderNumber).toBeGreaterThan(page1.body.data[1].orderNumber);
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await http()
      .get('/orders')
      .query({ email: 'alice@example.com', limit: 2, cursor: page1.body.nextCursor })
      .expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();
    expect([...page1.body.data, ...page2.body.data].every((o: { customerEmail: string }) => o.customerEmail === 'alice@example.com')).toBe(true);
  });
});

describe('GET /products', () => {
  it('reports price and availability for the chosen currency', async () => {
    const res = await http().get('/products').query({ currency: 'EUR' }).expect(200);
    const byId = Object.fromEntries(res.body.data.map((p: { id: string }) => [p.id, p]));

    expect(byId['prod-smart-plug-uk']).toMatchObject({ priceMinor: null, available: false });
    expect(byId['prod-linen-cushion']).toMatchObject({ priceMinor: 3500, available: true });
    expect(byId['prod-three-seat-sofa']).toMatchObject({ stockStatus: 'out_of_stock', available: false, maxQuantity: 0 });
    expect(byId['prod-walnut-bookshelf']).toMatchObject({ stockStatus: 'backorder', available: true, maxQuantity: null });
    expect(byId['prod-desk-lamp']).toMatchObject({ stockStatus: 'low_stock', maxQuantity: 1 });
  });
});

describe('product lock order', () => {
  it('is the same in JavaScript (reserve) and in Postgres (release), so they cannot deadlock', async () => {
    const ids = ['prod-b', 'Prod-A', 'prod_a', 'prod-a', 'PROD-Z', 'prod.1', 'prod-10', 'prod-9', 'zed', 'Émile', 'émile', 'apple'];
    const rows = await ctx.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM unnest(${ids}::text[]) AS t(id) ORDER BY id COLLATE "C"`;
    expect([...ids].sort(compareLockOrder)).toEqual(rows.map((r) => r.id));
  });
});
