import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOrder, pay } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

let api: TestContext;

beforeAll(async () => {
  api = await createTestApp();
});

beforeEach(async () => {
  await resetDatabase(api.prisma);
});

afterAll(async () => {
  await api?.app.close();
});

const lookup = (email: string) => request(api.app.getHttpServer()).get('/customers/lookup').query({ email });

describe('GET /customers/lookup', () => {
  it('returns the profile that decides currency and VAT, with coupon availability', async () => {
    const res = await lookup('  Brian@Example.com ').expect(200);

    expect(res.body).toMatchObject({
      name: expect.any(String),
      email: 'brian@example.com',
      deliveryCountry: 'IE',
      orderCurrency: 'EUR',
      vatRateBp: 2300,
      completedOrdersCount: expect.any(Number),
    });
    expect(res.body.coupons).toEqual(
      expect.arrayContaining([
        { code: 'SAVE12_5', percentageBp: 1250, category: null, availability: 'available' },
        expect.objectContaining({ code: 'SUMMER5', availability: 'expired' }),
      ]),
    );
  });

  it('shows a coupon as reserved while an unpaid order holds it, and used once paid', async () => {
    const order = await createOrder(api, { items: [{ productId: 'prod-oak-desk', quantity: 1 }], couponCode: 'FURNITURE20' });
    const coupon = async () =>
      (await lookup('alice@example.com').expect(200)).body.coupons.find((c: { code: string }) => c.code === 'FURNITURE20');

    expect((await coupon()).availability).toBe('reserved');
    await pay(api, order.id, 'success').expect(201);
    expect((await coupon()).availability).toBe('used');
  });

  it('returns 404 for an unknown email and 400 for an invalid one', async () => {
    expect((await lookup('nobody@example.com').expect(404)).body.error.code).toBe('CUSTOMER_NOT_FOUND');
    expect((await lookup('not-an-email').expect(400)).body.error.code).toBe('VALIDATION_ERROR');
  });
});
