import { randomBytes } from 'node:crypto';
import 'reflect-metadata';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAINTENANCE_QUEUE } from '../src/worker/queue-config';
import { WorkerModule } from '../src/worker/worker.module';
import { createOrder, makeDue, sleep } from './setup/helpers';
import { createTestApp, resetDatabase, type TestContext } from './setup/test-app';

/**
 * End-to-end: the separately started worker process expires an order on its own,
 * with no API request and no browser involved (brief §7.2).
 */
const prefix = `test-${randomBytes(4).toString('hex')}`;
let api: TestContext;
let worker: INestApplicationContext;

beforeAll(async () => {
  api = await createTestApp();
  await resetDatabase(api.prisma);
  process.env['QUEUE_PREFIX'] = prefix;
  process.env['EXPIRY_SWEEP_INTERVAL_MS'] = '200';
  worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false });
});

afterAll(async () => {
  await worker?.close();
  await api?.app.close();
  const queue = new Queue(MAINTENANCE_QUEUE, { connection: { url: process.env['REDIS_URL'] ?? 'redis://localhost:6379' }, prefix });
  await queue.obliterate({ force: true });
  await queue.close();
});

describe('expiry worker', () => {
  it('expires an unpaid order on schedule without any API traffic', async () => {
    const order = await createOrder(api);
    await makeDue(api, order.id);

    let status = 'pending';
    for (let i = 0; i < 50 && status !== 'expired'; i++) {
      await sleep(100);
      status = (await api.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus;
    }
    expect(status).toBe('expired');
  });
});
