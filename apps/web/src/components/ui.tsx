import { useEffect, useState, type ReactNode } from 'react';
import { serverNow } from '../api/client';
import type { OrderStatus, PaymentStatus } from '../api/types';
import { errorMessage } from '../lib/errors';
import { ORDER_STATUS, PAYMENT_STATUS, type Tone } from '../lib/format';

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function StatusBadges({ orderStatus, paymentStatus }: { orderStatus: OrderStatus; paymentStatus: PaymentStatus }) {
  const order = ORDER_STATUS[orderStatus];
  const payment = PAYMENT_STATUS[paymentStatus];
  return (
    <span className="badges">
      <Badge tone={order.tone}>{order.label}</Badge>
      {payment.label !== order.label && <Badge tone={payment.tone}>{payment.label}</Badge>}
    </span>
  );
}

export function ErrorMessage({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="alert alert-danger" role="alert">
      <span>{errorMessage(error)}</span>
      {onRetry && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="muted" role="status">
      {label}
    </p>
  );
}

/** Server-corrected current time, re-rendering every `intervalMs` while `active`. */
export function useServerNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!active) return;
    setNow(serverNow());
    const id = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
  return now;
}
