import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { seedReferenceData } from '../../prisma/seed-reference';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { testDatabaseUrl } from './test-db';

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
}

/** Boots the real application (real DB, real SQL) against the test database. */
export async function createTestApp(): Promise<TestContext> {
  // ConfigModule does not override variables that are already set.
  process.env['DATABASE_URL'] = testDatabaseUrl();
  const app = await NestFactory.create(AppModule, { logger: false });
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

/** Empties every table and re-inserts reference data, so each test starts identical. */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
  await seedReferenceData(prisma);
}
