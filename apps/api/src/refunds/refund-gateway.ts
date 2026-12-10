import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Currency } from '../orders/domain/types';

export interface RefundRequest {
  refundId: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
  /**
   * Sent to the provider so that repeating the call (worker retry after a crash or a
   * timeout) never refunds twice. One key per refund request.
   */
  idempotencyKey: string;
}

export interface RefundResult {
  providerReference: string;
}

/**
 * Seam for the payment provider's refund API. Throwing means "not refunded (yet)": the
 * worker retries with backoff and, after the last attempt, marks the refund failed.
 */
export abstract class RefundGateway {
  abstract refund(request: RefundRequest): Promise<RefundResult>;
}

/** REFUND_FAILURE_RATE (0..1) injects random provider failures to demonstrate retries. */
@Injectable()
export class SimulatedRefundGateway extends RefundGateway {
  private readonly logger = new Logger(SimulatedRefundGateway.name);
  private readonly failureRate: number;

  constructor(config: ConfigService) {
    super();
    this.failureRate = Number(config.get('REFUND_FAILURE_RATE') ?? 0);
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    if (this.failureRate > 0 && Math.random() < this.failureRate) {
      this.logger.warn(`Simulated refund provider failure for order ${request.orderId}`);
      throw new Error('Simulated refund provider error (REFUND_FAILURE_RATE)');
    }
    return { providerReference: `sim_ref_${randomBytes(8).toString('hex')}` };
  }
}
