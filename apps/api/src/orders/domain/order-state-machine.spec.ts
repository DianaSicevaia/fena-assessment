import { describe, expect, it } from 'vitest';
import {
  availableActions,
  canTransition,
  INITIAL_ORDER_STATE,
  InvalidTransitionError,
  transition,
  type OrderEvent,
  type OrderState,
} from './order-state-machine';
import type { PaymentStatus } from './types';

const ALL_PAYMENT_STATUSES: PaymentStatus[] = ['pending', 'failed', 'paid', 'expired', 'refund_pending', 'refunded'];
const ALL_EVENTS: OrderEvent[] = ['PAYMENT_FAILED', 'PAYMENT_SUCCEEDED', 'EXPIRE', 'REFUND_REQUESTED', 'REFUND_SUCCEEDED', 'REFUND_FAILED'];

/** Expected transition table (docs/01 §4.2): event → payment status before → state after. */
const EXPECTED: Record<OrderEvent, Partial<Record<PaymentStatus, OrderState>>> = {
  PAYMENT_FAILED: {
    pending: { orderStatus: 'pending_payment', paymentStatus: 'failed' },
    failed: { orderStatus: 'pending_payment', paymentStatus: 'failed' },
  },
  PAYMENT_SUCCEEDED: {
    pending: { orderStatus: 'confirmed', paymentStatus: 'paid' },
    failed: { orderStatus: 'confirmed', paymentStatus: 'paid' },
  },
  EXPIRE: {
    pending: { orderStatus: 'cancelled', paymentStatus: 'expired' },
    failed: { orderStatus: 'cancelled', paymentStatus: 'expired' },
  },
  REFUND_REQUESTED: { paid: { orderStatus: 'confirmed', paymentStatus: 'refund_pending' } },
  REFUND_SUCCEEDED: { refund_pending: { orderStatus: 'refunded', paymentStatus: 'refunded' } },
  REFUND_FAILED: { refund_pending: { orderStatus: 'confirmed', paymentStatus: 'paid' } },
};

/** Any order status consistent with a payment status (mirrors the DB CHECK constraint). */
function stateFor(paymentStatus: PaymentStatus): OrderState {
  const orderStatus = ({
    pending: 'pending_payment',
    failed: 'pending_payment',
    paid: 'confirmed',
    refund_pending: 'confirmed',
    expired: 'cancelled',
    refunded: 'refunded',
  } as const)[paymentStatus];
  return { orderStatus, paymentStatus };
}

describe('order state machine', () => {
  it('starts as pending_payment / pending', () => {
    expect(INITIAL_ORDER_STATE).toEqual({ orderStatus: 'pending_payment', paymentStatus: 'pending' });
  });

  // Exhaustive: every event × every status is either the documented transition or rejected.
  for (const event of ALL_EVENTS) {
    for (const status of ALL_PAYMENT_STATUSES) {
      const expected = EXPECTED[event][status];
      it(`${event} from ${status} → ${expected ? `${expected.orderStatus}/${expected.paymentStatus}` : 'rejected'}`, () => {
        if (expected) {
          expect(transition(stateFor(status), event)).toEqual(expected);
        } else {
          expect(canTransition(stateFor(status), event)).toBe(false);
          expect(() => transition(stateFor(status), event)).toThrow(InvalidTransitionError);
        }
      });
    }
  }

  it('treats expired and refunded as terminal', () => {
    for (const terminal of ['expired', 'refunded'] as const) {
      expect(ALL_EVENTS.filter((e) => canTransition(stateFor(terminal), e))).toEqual([]);
    }
  });
});

describe('availableActions', () => {
  const expiresAt = new Date('2026-01-01T10:10:00Z');
  const before = new Date('2026-01-01T10:09:59Z');

  it('offers pay while unpaid and inside the window', () => {
    expect(availableActions(stateFor('pending'), expiresAt, before)).toEqual(['pay']);
    expect(availableActions(stateFor('failed'), expiresAt, before)).toEqual(['pay']);
  });

  it('hides pay once the window has elapsed, even before the sweeper runs', () => {
    expect(availableActions(stateFor('pending'), expiresAt, expiresAt)).toEqual([]);
  });

  it('offers refund only for paid orders', () => {
    expect(availableActions(stateFor('paid'), expiresAt, before)).toEqual(['refund']);
    expect(availableActions(stateFor('refund_pending'), expiresAt, before)).toEqual([]);
    expect(availableActions(stateFor('refunded'), expiresAt, before)).toEqual([]);
  });
});
