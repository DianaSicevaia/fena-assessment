import { Injectable, Logger } from '@nestjs/common';
import type { NotificationType } from '../generated/prisma/client';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { Mailer } from './mailer';
import { renderOrderConfirmation, type RenderedEmail } from './order-confirmation.template';
import type { OrderDetailDto } from '../orders/order.mapper';

export interface EmailJobData {
  orderId: string;
  type: NotificationType;
}

export interface AttemptInfo {
  /** 1-based number of this attempt. */
  attempt: number;
  maxAttempts: number;
}

export type EmailJobResult = { status: 'sent' } | { status: 'skipped'; reason: string };

const RENDERERS: Partial<Record<NotificationType, (order: OrderDetailDto) => RenderedEmail>> = {
  order_confirmation: renderOrderConfirmation,
};

/**
 * Sends one notification email and records its delivery state.
 *
 * Delivery is at-least-once: a job may be retried after a crash between "sent" and
 * "recorded". The `sent` check below suppresses duplicates in every other case.
 * Throwing tells the queue to retry with exponential backoff; on the last attempt the
 * notification is marked `failed` (dead letter) and stays visible for support/replay.
 */
@Injectable()
export class EmailNotificationProcessor {
  private readonly logger = new Logger(EmailNotificationProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly mailer: Mailer,
  ) {}

  async process(job: EmailJobData, info: AttemptInfo): Promise<EmailJobResult> {
    const where = { orderId_type: { orderId: job.orderId, type: job.type } };
    const notification = await this.prisma.emailNotification.findUnique({ where });
    if (!notification) return { status: 'skipped', reason: 'notification record not found' };
    if (notification.status === 'sent') return { status: 'skipped', reason: 'already sent' };

    const render = RENDERERS[job.type];
    if (!render) return { status: 'skipped', reason: `no template for ${job.type}` };

    try {
      const email = render(await this.orders.getById(job.orderId));
      await this.mailer.send({ to: notification.recipient, ...email });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const final = info.attempt >= info.maxAttempts;
      await this.prisma.emailNotification.update({
        where,
        data: { attempts: { increment: 1 }, lastError: message.slice(0, 500), status: final ? 'failed' : 'pending' },
      });
      this.logger.warn(
        `${job.type} for order ${job.orderId} failed (attempt ${info.attempt}/${info.maxAttempts})` +
          (final ? ' — giving up, marked failed' : ' — will retry'),
      );
      throw err;
    }

    await this.prisma.emailNotification.update({
      where,
      data: { attempts: { increment: 1 }, status: 'sent', sentAt: new Date(), lastError: null },
    });
    this.logger.log(`${job.type} sent for order ${job.orderId} to ${notification.recipient}`);
    return { status: 'sent' };
  }
}
