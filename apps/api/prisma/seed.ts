/**
 * Inserts reference customers, coupons and products.
 *
 * Idempotent and non-destructive: existing rows are left untouched, so running it
 * against a database with live orders never desynchronises stock or coupon
 * reservations. For a clean slate use `pnpm db:reset` (drops, migrates, seeds).
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { customers, products } from './seed-data';

async function main(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

  try {
    for (const p of products) {
      await prisma.product.upsert({
        where: { id: p.id },
        update: {},
        create: {
          id: p.id,
          name: p.name,
          shortDescription: p.shortDescription,
          inStock: p.inStock,
          allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
          category: p.category,
          priceGbpMinor: p.priceList.gbpMinor ?? null,
          priceEurMinor: p.priceList.eurMinor ?? null,
        },
      });
    }

    for (const c of customers) {
      await prisma.customer.upsert({
        where: { id: c.id },
        update: {},
        create: {
          id: c.id,
          name: c.name,
          email: c.email.trim().toLowerCase(),
          deliveryCountry: c.deliveryCountry,
          orderCurrency: c.orderCurrency,
          completedOrdersCount: c.completedOrdersCount,
          abandonedOrdersCount: c.abandonedOrdersCount,
        },
      });

      for (const coupon of c.discountCoupons) {
        await prisma.discountCoupon.upsert({
          where: { customerId_code: { customerId: c.id, code: coupon.code } },
          update: {},
          create: {
            customerId: c.id,
            code: coupon.code,
            expired: coupon.expired,
            discountPercentage: coupon.discountPercentage,
            category: coupon.category,
          },
        });
      }
    }

    const [productCount, customerCount, couponCount] = await Promise.all([
      prisma.product.count(),
      prisma.customer.count(),
      prisma.discountCoupon.count(),
    ]);
    console.log(`Seed complete: ${productCount} products, ${customerCount} customers, ${couponCount} coupons.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
