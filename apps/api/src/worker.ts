import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // SIGTERM/SIGINT → close BullMQ worker gracefully, then disconnect Prisma.
  app.enableShutdownHooks();
  new Logger('Worker').log('Worker started');
}

void bootstrap();
