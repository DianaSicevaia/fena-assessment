import type { PrismaClient } from '../src/generated/prisma/client';
import { customers, products } from './seed-data';

/**
 * Inserts reference customers, coupons and products. Existing rows are left untouched
 * (`update: {}`), so running it against a database with live orders never
 * desynchronises stock or coupon reservations.
 */
export async function seedReferenceData(prisma: PrismaClient): Promise<void> {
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
}
