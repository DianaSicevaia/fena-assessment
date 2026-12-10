import type { OrderStatus, PaymentStatus } from './types';

/**
 * Single source of truth for order/payment status transitions (docs/01 §4.2).
 *
 * The persistence layer turns `sourcePaymentStatuses(event)` into the WHERE clause of a
 * conditional UPDATE, so the database, not an in-memory check, decides races
 * (double click, pay vs. expire).
 */

export interface OrderState {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
}

export type OrderEvent =
  | 'PAYMENT_FAILED'
  | 'PAYMENT_SUCCEEDED'
  | 'EXPIRE'
  | 'REFUND_REQUESTED'
  | 'REFUND_SUCCEEDED'
  | 'REFUND_FAILED';

interface TransitionRule {
  from: readonly PaymentStatus[];
  to: OrderState;
}

const RULES: Readonly<Record<OrderEvent, TransitionRule>> = {
  PAYMENT_FAILED: { from: ['pending', 'failed'], to: { orderStatus: 'pending_payment', paymentStatus: 'failed' } },
  PAYMENT_SUCCEEDED: { from: ['pending', 'failed'], to: { orderStatus: 'confirmed', paymentStatus: 'paid' } },
  EXPIRE: { from: ['pending', 'failed'], to: { orderStatus: 'cancelled', paymentStatus: 'expired' } },
  REFUND_REQUESTED: { from: ['paid'], to: { orderStatus: 'confirmed', paymentStatus: 'refund_pending' } },
  REFUND_SUCCEEDED: { from: ['refund_pending'], to: { orderStatus: 'refunded', paymentStatus: 'refunded' } },
  REFUND_FAILED: { from: ['refund_pending'], to: { orderStatus: 'confirmed', paymentStatus: 'paid' } },
};

export const INITIAL_ORDER_STATE: Readonly<OrderState> = { orderStatus: 'pending_payment', paymentStatus: 'pending' };

export class InvalidTransitionError extends Error {
  constructor(
    readonly event: OrderEvent,
    readonly from: PaymentStatus,
  ) {
    super(`cannot apply ${event} when payment status is ${from}`);
  }
}

export function sourcePaymentStatuses(event: OrderEvent): readonly PaymentStatus[] {
  return RULES[event].from;
}

export function targetState(event: OrderEvent): OrderState {
  return { ...RULES[event].to };
}

export function canTransition(state: OrderState, event: OrderEvent): boolean {
  return RULES[event].from.includes(state.paymentStatus);
}

export function transition(state: OrderState, event: OrderEvent): OrderState {
  if (!canTransition(state, event)) throw new InvalidTransitionError(event, state.paymentStatus);
  return { ...RULES[event].to };
}

export type OrderAction = 'pay' | 'refund';

/** Customer-facing actions currently available, used by the API and UI. */
export function availableActions(state: OrderState, expiresAt: Date, now: Date): OrderAction[] {
  const actions: OrderAction[] = [];
  if (canTransition(state, 'PAYMENT_SUCCEEDED') && now < expiresAt) actions.push('pay');
  if (canTransition(state, 'REFUND_REQUESTED')) actions.push('refund');
  return actions;
}
