import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Seam for the email provider (SMTP locally, e.g. SES/SendGrid in production). */
export abstract class Mailer {
  abstract send(message: MailMessage): Promise<void>;
}

/**
 * SMTP mailer. Locally it delivers to Mailpit (http://localhost:8025).
 * EMAIL_FAILURE_RATE (0..1) injects random transient failures to demonstrate retries.
 */
@Injectable()
export class SmtpMailer extends Mailer {
  private readonly logger = new Logger(SmtpMailer.name);
  private readonly transport: Transporter;
  private readonly from: string;
  private readonly failureRate: number;

  constructor(config: ConfigService) {
    super();
    this.transport = createTransport({
      host: config.get<string>('SMTP_HOST') ?? 'localhost',
      port: Number(config.get('SMTP_PORT') ?? 1025),
      secure: false,
      connectionTimeout: 5_000,
    });
    this.from = config.get<string>('EMAIL_FROM') ?? 'Fena Shop <orders@shop.example>';
    this.failureRate = Number(config.get('EMAIL_FAILURE_RATE') ?? 0);
  }

  async send(message: MailMessage): Promise<void> {
    if (this.failureRate > 0 && Math.random() < this.failureRate) {
      this.logger.warn(`Simulated SMTP failure for ${message.to}`);
      throw new Error('Simulated transient SMTP failure (EMAIL_FAILURE_RATE)');
    }
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
