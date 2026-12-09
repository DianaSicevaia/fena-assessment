/**
 * `pnpm db:seed` entry point. Idempotent and non-destructive; for a clean slate use
 * `pnpm db:reset` (drops, migrates, seeds).
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { seedReferenceData } from './seed-reference';

async function main(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    await seedReferenceData(prisma);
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
