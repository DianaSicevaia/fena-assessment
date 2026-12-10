import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EmailNotificationProcessor } from '../notifications/email-notification.processor';
import { Mailer, SmtpMailer } from '../notifications/mailer';
import { OrderExpiryService } from '../orders/order-expiry.service';
import { OrdersService } from '../orders/orders.service';
import { EventPublisher } from '../outbox/event-publisher';
import { OutboxRelay } from '../outbox/outbox-relay';
import { PrismaModule } from '../prisma/prisma.module';
import { BullMqEventPublisher } from './bullmq-event-publisher';
import { EmailConsumer } from './email.consumer';
import { ExpiryScheduler } from './expiry.scheduler';

/**
 * Background worker process: no HTTP server, only scheduled and queued jobs.
 * Scales independently of the API (docs/01 §5).
 *
 *   outbox_events ──OutboxRelay──▶ BullMQ "notifications" ──EmailConsumer──▶ SMTP
 *   BullMQ scheduler ──▶ "maintenance" ──ExpiryScheduler──▶ OrderExpiryService
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule],
  providers: [
    OrdersService,
    OrderExpiryService,
    ExpiryScheduler,
    OutboxRelay,
    { provide: EventPublisher, useClass: BullMqEventPublisher },
    EmailNotificationProcessor,
    EmailConsumer,
    { provide: Mailer, useClass: SmtpMailer },
  ],
})
export class WorkerModule {}
