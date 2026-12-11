import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Currency } from '../orders/domain/types';

export type SimulatedOutcome = 'success' | 'failure';

export interface ChargeRequest {
  orderId: string;
  amountMinor: number;
  currency: Currency;
  /** One per attempt: a retried call for the same attempt is never charged twice. */
  idempotencyKey: string;
  /** Simulation only: the customer chooses the result in the UI. */
  simulate: SimulatedOutcome;
}

export type ChargeResult =
  | { ok: true; providerReference: string }
  | { ok: false; providerReference: string; failureReason: string };

/**
 * Seam for a real payment provider. The production adapter would call the provider's
 * API (with the attempt's idempotency key) and usually receive
 * the final result asynchronously via webhook.
 */
export abstract class PaymentGateway {
  abstract charge(request: ChargeRequest): Promise<ChargeResult>;
}

@Injectable()
export class SimulatedPaymentGateway extends PaymentGateway {
  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const providerReference = `sim_pay_${randomBytes(8).toString('hex')}`;
    return request.simulate === 'success'
      ? { ok: true, providerReference }
      : { ok: false, providerReference, failureReason: 'card_declined' };
  }
}
