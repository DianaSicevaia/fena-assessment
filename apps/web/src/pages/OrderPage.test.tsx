import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { OrderDetail } from '../api/types';
import { mockApi, orderFixture, renderRoute } from '../test/utils';
import { OrderPage, pollInterval } from './OrderPage';

const renderOrder = (order: OrderDetail, onPost?: (path: string) => { status?: number; body?: unknown } | undefined) => {
  const requests = mockApi((req) => {
    if (req.method === 'GET' && req.path === `/orders/${order.id}`) return { body: order };
    if (req.method === 'POST') return onPost?.(req.path);
    return undefined;
  });
  renderRoute(<OrderPage />, { path: '/orders/:id', url: `/orders/${order.id}` });
  return requests;
};

describe('OrderPage — payment', () => {
  it('shows the countdown and pays with an Idempotency-Key', async () => {
    const order = orderFixture();
    const paid = orderFixture({ orderStatus: 'confirmed', paymentStatus: 'paid', availableActions: ['refund'] });
    const requests = renderOrder(order, (path) => (path.endsWith('/payments') ? { status: 201, body: paid } : undefined));

    expect(await screen.findByText('Order #7')).toBeInTheDocument();
    expect(screen.getByText(/Time left to pay/)).toHaveTextContent(/\d:\d\d/);

    await userEvent.click(screen.getByRole('button', { name: 'Pay £418.80' }));

    expect(await screen.findByText('Confirmed')).toBeInTheDocument();
    const payment = requests.find((r) => r.method === 'POST')!;
    expect(payment.path).toBe(`/orders/${order.id}/payments`);
    expect(payment.body).toEqual({ outcome: 'success' });
    expect(payment.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.queryByRole('button', { name: /Pay/ })).not.toBeInTheDocument();
  });

  it('disables payment once the window has closed, even before the server marks it expired', async () => {
    renderOrder(orderFixture({ expiresAt: new Date(Date.now() - 1_000).toISOString() }));

    expect(await screen.findByText('Payment window closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Pay / })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Simulate a declined card' })).toBeDisabled();
  });

  it('explains a declined payment and lets the customer try again', async () => {
    renderOrder(
      orderFixture({
        paymentStatus: 'failed',
        paymentAttempts: [
          { id: 'a1', outcome: 'failed', failureReason: 'card_declined', amountMinor: 41880, providerReference: null, createdAt: new Date().toISOString() },
        ],
      }),
    );
    expect(await screen.findByText(/last payment was declined \(card_declined\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay £418.80' })).toBeEnabled();
  });

  it('shows the server error when the payment is rejected (window closed meanwhile)', async () => {
    renderOrder(orderFixture(), () => ({
      status: 409,
      body: { error: { code: 'ORDER_EXPIRED', message: 'The payment window for this order has closed' } },
    }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pay £418.80' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The 10-minute payment window has closed');
  });

  it('shows a payment in progress elsewhere and blocks paying meanwhile', async () => {
    renderOrder(orderFixture({ paymentInProgress: true, availableActions: [] }));
    expect(await screen.findByText(/A payment is being processed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay £418.80' })).toBeDisabled();
    expect(pollInterval(orderFixture({ paymentInProgress: true }))).toBe(1000);
  });

  it('describes an expired order', async () => {
    renderOrder(orderFixture({ orderStatus: 'cancelled', paymentStatus: 'expired', availableActions: [], expiredAt: new Date().toISOString() }));
    expect(await screen.findByText(/Not paid within 10 minutes/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).not.toBeInTheDocument();
  });
});

describe('OrderPage — refund', () => {
  const paid = orderFixture({
    orderStatus: 'confirmed',
    paymentStatus: 'paid',
    availableActions: ['refund'],
    notifications: [{ type: 'order_confirmation', recipient: 'alice@example.com', status: 'sent', attempts: 1, lastError: null, sentAt: new Date().toISOString() }],
  });

  it('asks for confirmation, then requests the refund and shows it in progress', async () => {
    const pending = {
      ...paid,
      paymentStatus: 'refund_pending' as const,
      availableActions: [],
      refund: { status: 'pending' as const, amountMinor: 41880, attempts: 0, lastError: null, providerReference: null, requestedAt: new Date().toISOString(), completedAt: null },
    };
    const requests = renderOrder(paid, (path) => (path.endsWith('/refund') ? { status: 202, body: pending } : undefined));

    await userEvent.click(await screen.findByRole('button', { name: 'Request a full refund' }));
    expect(requests.some((r) => r.method === 'POST')).toBe(false); // not before confirming
    expect(screen.getByText(/Refund the full amount of/)).toHaveTextContent('£418.80');

    await userEvent.click(screen.getByRole('button', { name: 'Confirm refund' }));

    expect(await screen.findByText(/is being processed/)).toBeInTheDocument();
    expect(requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`/orders/${paid.id}/refund`]);
    expect(screen.queryByRole('button', { name: 'Request a full refund' })).not.toBeInTheDocument();
  });

  it('shows a failed refund and offers to request it again', async () => {
    renderOrder({
      ...paid,
      refund: { status: 'failed', amountMinor: 41880, attempts: 5, lastError: 'provider unavailable', providerReference: null, requestedAt: new Date().toISOString(), completedAt: new Date().toISOString() },
    });
    expect(await screen.findByText(/failed after 5 tries \(provider unavailable\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request a full refund' })).toBeEnabled();
  });

  it('shows the email delivery state', async () => {
    renderOrder(paid);
    await waitFor(() => expect(screen.getByText('Order confirmation')).toBeInTheDocument());
    expect(screen.getByText('sent')).toBeInTheDocument();
  });
});

describe('pollInterval', () => {
  const now = Date.now();
  it('polls fast while a refund is in flight and stops when the order is settled', () => {
    expect(pollInterval(orderFixture({ paymentStatus: 'refund_pending' }), now)).toBe(1000);
    expect(pollInterval(orderFixture({ paymentStatus: 'refunded', orderStatus: 'refunded' }), now)).toBe(false);
    expect(pollInterval(orderFixture({ paymentStatus: 'expired', orderStatus: 'cancelled' }), now)).toBe(false);
  });

  it('waits for the sweeper after the payment window has passed', () => {
    const order = orderFixture();
    expect(pollInterval(order, now)).toBe(10_000);
    expect(pollInterval(order, Date.parse(order.expiresAt) + 1)).toBe(2000);
  });

  it('keeps polling a paid order until its email has been sent', () => {
    const paid = orderFixture({ paymentStatus: 'paid', orderStatus: 'confirmed' });
    const email = { type: 'order_confirmation' as const, recipient: 'a@b.c', attempts: 0, lastError: null, sentAt: null };
    expect(pollInterval({ ...paid, notifications: [{ ...email, status: 'pending' }] }, now)).toBe(2000);
    expect(pollInterval({ ...paid, notifications: [{ ...email, status: 'sent' }] }, now)).toBe(false);
  });
});
