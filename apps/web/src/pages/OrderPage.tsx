import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, serverNow } from '../api/client';
import type { OrderDetail } from '../api/types';
import { Badge, ErrorMessage, Loading, StatusBadges, useServerNow } from '../components/ui';
import { newIdempotencyKey } from '../lib/errors';
import { EVENT_LABEL, formatCountdown, formatDateTime, formatMoney, formatPercentBp } from '../lib/format';
import { useSession } from '../state/session';

/**
 * How often to re-read the order. Background work (expiry sweeper, refund worker, email
 * worker) changes it without any action on this page, so it is polled only while something
 * is still in flight; a settled order is not polled.
 */
export function pollInterval(order: OrderDetail | undefined, now: number = serverNow()): number | false {
  if (!order) return false;
  if (order.paymentStatus === 'refund_pending' || order.paymentInProgress) return 1000;
  if (order.paymentStatus === 'pending' || order.paymentStatus === 'failed') {
    // Past the window: wait for the sweeper (≤15 s) to mark it expired.
    return now >= Date.parse(order.expiresAt) ? 2000 : 10_000;
  }
  if (order.notifications.some((n) => n.status === 'pending')) return 2000;
  return false;
}

export function OrderPage() {
  const { id = '' } = useParams();
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.order(id),
    refetchInterval: (query) => pollInterval(query.state.data),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

  if (order.isPending) return <Loading />;
  if (order.isError) return <ErrorMessage error={order.error} onRetry={() => void order.refetch()} />;
  return <OrderView order={order.data} />;
}

function OrderView({ order }: { order: OrderDetail }) {
  const money = (minor: number) => formatMoney(minor, order.currency);
  return (
    <div className="order-page">
      <p>
        <Link to="/orders">← My orders</Link>
      </p>
      <header className="order-header">
        <div>
          <h1>Order #{order.orderNumber}</h1>
          <p className="muted">
            Placed {formatDateTime(order.createdAt)} by {order.customer.name} ({order.customer.email})
          </p>
        </div>
        <StatusBadges orderStatus={order.orderStatus} paymentStatus={order.paymentStatus} />
      </header>

      <PaymentPanel order={order} />
      <RefundPanel order={order} />

      <div className="order-grid">
        <section className="card">
          <h2>Items</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Product</th>
                <th className="num">Qty</th>
                <th className="num">Unit price</th>
                <th className="num">Discount</th>
                <th className="num">Net</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr key={i.productId}>
                  <td>{i.productName}</td>
                  <td className="num">{i.quantity}</td>
                  <td className="num">{money(i.unitPriceMinor)}</td>
                  <td className="num">{i.discountMinor > 0 ? `−${money(i.discountMinor)}` : '—'}</td>
                  <td className="num">{money(i.netMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="totals">
            <dt>Subtotal (excl. VAT)</dt>
            <dd>{money(order.totals.subtotalMinor)}</dd>
            {order.coupon && (
              <>
                <dt>
                  Discount {order.coupon.code} ({formatPercentBp(order.coupon.percentageBp)}
                  {order.coupon.category ? `, ${order.coupon.category} only` : ''})
                </dt>
                <dd className="success-text">−{money(order.totals.discountMinor)}</dd>
              </>
            )}
            <dt>
              VAT {formatPercentBp(order.vatRateBp)} ({order.deliveryCountry})
            </dt>
            <dd>{money(order.totals.vatMinor)}</dd>
            <dt className="total">Total</dt>
            <dd className="total">{money(order.totals.totalMinor)}</dd>
          </dl>
        </section>

        <div className="stack">
          <Notifications order={order} />
          <PaymentAttempts order={order} />
          <Timeline order={order} />
        </div>
      </div>
    </div>
  );
}

function useOrderMutation<T>(order: OrderDetail, fn: (arg: T) => Promise<OrderDetail>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (updated) => {
      queryClient.setQueryData(['order', order.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      void queryClient.invalidateQueries({ queryKey: ['customer'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
    },
    // The server rejected the action because the order changed (expired, already paid…):
    // show the message and the fresh state.
    onError: () => void queryClient.invalidateQueries({ queryKey: ['order', order.id] }),
  });
}

/** Where "Order again" hands over the coupon of the expired order (read by the cart). */
export interface ReorderState {
  couponCode: string | null;
}

/**
 * An expired order cannot be revived (its stock and coupon were released and prices may have
 * changed), so "Order again" refills the cart with the same items and coupon and opens the
 * shop: the customer sees today's totals from the server before placing a new order.
 */
function ExpiredPanel({ order }: { order: OrderDetail }) {
  const { email, restoreItems } = useSession();
  const navigate = useNavigate();
  // The cart and the coupons belong to the signed-in customer.
  const ownOrder = email === order.customer.email;

  const orderAgain = () => {
    restoreItems(order.items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
    const state: ReorderState = { couponCode: order.coupon?.code ?? null };
    void navigate('/', { state });
  };

  return (
    <div className="alert alert-neutral expired-panel">
      <span>
        Not paid within 10 minutes — the order was cancelled{order.expiredAt ? ` at ${formatDateTime(order.expiredAt)}` : ''}. Stock and
        coupon were released.
      </span>
      {ownOrder && (
        <button type="button" className="btn btn-primary" onClick={orderAgain}>
          Order these items again
        </button>
      )}
    </div>
  );
}

function PaymentPanel({ order }: { order: OrderDetail }) {
  const awaiting = order.paymentStatus === 'pending' || order.paymentStatus === 'failed';
  const now = useServerNow(awaiting);
  const remaining = Date.parse(order.expiresAt) - now;
  const pay = useOrderMutation(order, (outcome: 'success' | 'failure') => api.pay(order.id, outcome, newIdempotencyKey()));

  if (order.paymentStatus === 'expired') return <ExpiredPanel order={order} />;
  if (!awaiting) return null;

  const canPay = order.availableActions.includes('pay') && remaining > 0;
  const lastAttempt = order.paymentAttempts[0];

  return (
    <section className="card payment" aria-labelledby="payment-heading">
      <div className="payment-head">
        <h2 id="payment-heading">Payment</h2>
        {remaining > 0 ? (
          <span className={`countdown ${remaining < 60_000 ? 'countdown-urgent' : ''}`} aria-live="off">
            Time left to pay: <strong>{formatCountdown(remaining)}</strong>
          </span>
        ) : (
          <Badge tone="danger">Payment window closed</Badge>
        )}
      </div>
      {order.paymentStatus === 'failed' && lastAttempt?.failureReason && (
        <p className="danger-text">Your last payment was declined ({lastAttempt.failureReason}). You can try again.</p>
      )}
      {order.paymentInProgress && !pay.isPending && (
        <p className="muted" role="status">
          A payment is being processed (perhaps in another tab). This page updates when it completes.
        </p>
      )}
      {remaining <= 0 && !order.paymentInProgress && (
        <p className="muted">The order will be cancelled shortly and the reserved stock released.</p>
      )}
      <p className="muted small">Payments are simulated: choose the result the payment provider should return.</p>
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={!canPay || pay.isPending} onClick={() => pay.mutate('success')}>
          {pay.isPending && pay.variables === 'success' ? 'Paying…' : `Pay ${formatMoney(order.totals.totalMinor, order.currency)}`}
        </button>
        <button type="button" className="btn" disabled={!canPay || pay.isPending} onClick={() => pay.mutate('failure')}>
          Simulate a declined card
        </button>
      </div>
      {pay.isError && <ErrorMessage error={pay.error} />}
    </section>
  );
}

function RefundPanel({ order }: { order: OrderDetail }) {
  const [confirming, setConfirming] = useState(false);
  const refund = useOrderMutation(order, () => api.refund(order.id));
  const money = (minor: number) => formatMoney(minor, order.currency);
  const canRefund = order.availableActions.includes('refund');

  if (!canRefund && !order.refund) return null;

  return (
    <section className="card refund" aria-labelledby="refund-heading">
      <h2 id="refund-heading">Refund</h2>
      {order.refund?.status === 'pending' && (
        <p role="status">
          <span className="spinner" aria-hidden /> Refund of {money(order.refund.amountMinor)} is being processed
          {order.refund.attempts > 0 && ` — the provider did not confirm yet (attempt ${order.refund.attempts}), retrying automatically`}.
        </p>
      )}
      {order.refund?.status === 'succeeded' && (
        <p className="success-text">
          {money(order.refund.amountMinor)} refunded{order.refund.completedAt ? ` on ${formatDateTime(order.refund.completedAt)}` : ''}.
        </p>
      )}
      {order.refund?.status === 'failed' && (
        <p className="danger-text">
          The last refund attempt failed after {order.refund.attempts} tries ({order.refund.lastError}). You can request it again.
        </p>
      )}
      {canRefund &&
        (confirming ? (
          <div className="row">
            <span>
              Refund the full amount of <strong>{money(order.totals.totalMinor)}</strong>?
            </span>
            <button
              type="button"
              className="btn btn-danger"
              disabled={refund.isPending}
              onClick={() => refund.mutate(undefined, { onSettled: () => setConfirming(false) })}
            >
              {refund.isPending ? 'Requesting…' : 'Confirm refund'}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirming(true)}>
            Request a full refund
          </button>
        ))}
      {refund.isError && <ErrorMessage error={refund.error} />}
    </section>
  );
}

const NOTIFICATION_LABEL = { order_confirmation: 'Order confirmation', refund_confirmation: 'Refund confirmation' } as const;

function Notifications({ order }: { order: OrderDetail }) {
  if (order.notifications.length === 0) return null;
  return (
    <section className="card">
      <h2>Emails</h2>
      <ul className="plain-list">
        {order.notifications.map((n) => (
          <li key={n.type}>
            <div className="row-between">
              <span>{NOTIFICATION_LABEL[n.type]}</span>
              <Badge tone={n.status === 'sent' ? 'success' : n.status === 'failed' ? 'danger' : 'info'}>
                {n.status === 'pending' ? (n.attempts > 0 ? `retrying (${n.attempts} failed)` : 'sending') : n.status}
              </Badge>
            </div>
            <span className="small muted">
              to {n.recipient}
              {n.sentAt && ` · ${formatDateTime(n.sentAt)}`}
              {n.status !== 'sent' && n.lastError && ` · ${n.lastError}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PaymentAttempts({ order }: { order: OrderDetail }) {
  if (order.paymentAttempts.length === 0) return null;
  return (
    <section className="card">
      <h2>Payment attempts</h2>
      <ul className="plain-list">
        {order.paymentAttempts.map((a) => (
          <li key={a.id} className="row-between">
            <span>
              {formatDateTime(a.createdAt)}
              {a.failureReason && <span className="small muted"> · {a.failureReason}</span>}
            </span>
            <Badge tone={a.outcome === 'succeeded' ? 'success' : 'danger'}>{a.outcome}</Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Timeline({ order }: { order: OrderDetail }) {
  return (
    <section className="card">
      <h2>History</h2>
      <ol className="timeline">
        {order.events.map((e, i) => (
          <li key={`${e.type}-${i}`}>
            <span>{EVENT_LABEL[e.type] ?? e.type}</span>
            <span className="small muted">{formatDateTime(e.createdAt)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
