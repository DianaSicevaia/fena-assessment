import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { OrderExpiryService } from '../orders/order-expiry.service';
import { PrismaModule } from '../prisma/prisma.module';
import { ExpiryScheduler } from './expiry.scheduler';

/**
 * Background worker process: no HTTP server, only scheduled and queued jobs.
 * Scales independently of the API (docs/01 §5).
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule],
  providers: [OrderExpiryService, ExpiryScheduler],
})
export class WorkerModule {}
