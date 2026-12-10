import type { Currency, OrderStatus, PaymentStatus } from '../api/types';

/** Amounts arrive as integer minor units (pence/cents); they are only divided for display. */
export function formatMoney(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(currency === 'EUR' ? 'en-IE' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
}

/** Basis points → "20%", "12.5%". */
export function formatPercentBp(bp: number): string {
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : Number(percent.toFixed(2))}%`;
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
}

/** Milliseconds → "9:05". Negative values show as "0:00". */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: Tone }> = {
  pending_payment: { label: 'Awaiting payment', tone: 'info' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};

export const PAYMENT_STATUS: Record<PaymentStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Payment pending', tone: 'info' },
  failed: { label: 'Payment failed', tone: 'danger' },
  paid: { label: 'Paid', tone: 'success' },
  expired: { label: 'Expired', tone: 'neutral' },
  refund_pending: { label: 'Refund in progress', tone: 'warning' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};

/** Timeline wording for order_events.type. */
export const EVENT_LABEL: Record<string, string> = {
  ORDER_CREATED: 'Order placed',
  PAYMENT_FAILED: 'Payment declined',
  PAYMENT_SUCCEEDED: 'Payment received',
  EXPIRED: 'Payment window closed — order cancelled',
  REFUND_REQUESTED: 'Refund requested',
  REFUND_SUCCEEDED: 'Refund completed',
  REFUND_FAILED: 'Refund failed',
};
