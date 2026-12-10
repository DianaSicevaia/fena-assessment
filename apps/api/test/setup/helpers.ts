import request from 'supertest';
import type { TestContext } from './test-app';

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface OrderSpec {
  email?: string;
  items?: { productId: string; quantity: number }[];
  couponCode?: string;
}

/** Creates an order through the public API and returns its JSON body. */
export async function createOrder(ctx: TestContext, spec: OrderSpec = {}) {
  const res = await request(ctx.app.getHttpServer())
    .post('/orders')
    .send({
      email: spec.email ?? 'alice@example.com',
      items: spec.items ?? [{ productId: 'prod-scented-candle', quantity: 1 }],
      couponCode: spec.couponCode,
    });
  if (res.status !== 201) throw new Error(`createOrder failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; totals: { totalMinor: number } };
}

export function pay(ctx: TestContext, orderId: string, outcome: 'success' | 'failure' = 'success', idempotencyKey?: string) {
  const req = request(ctx.app.getHttpServer()).post(`/orders/${orderId}/payments`);
  if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
  return req.send({ outcome });
}

/** Moves an order's payment window into the past, as if 11 minutes had elapsed. */
export async function makeDue(ctx: TestContext, orderId: string): Promise<void> {
  await ctx.prisma.$executeRaw`
    UPDATE orders
       SET created_at = now() - interval '11 minutes',
           expires_at = now() - interval '1 minute'
     WHERE id = ${orderId}::uuid`;
}

export async function stockOf(ctx: TestContext, productId: string): Promise<number> {
  return (await ctx.prisma.product.findUniqueOrThrow({ where: { id: productId } })).inStock;
}
