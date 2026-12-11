import { describe, expect, it } from 'vitest';
import type { OrderDetailDto } from '../orders/order.mapper';
import { formatMoney, formatPercentBp, renderOrderConfirmation } from './order-confirmation.template';
import { renderRefundConfirmation } from './refund-confirmation.template';

const order: OrderDetailDto = {
  id: '11111111-1111-4111-8111-111111111111',
  orderNumber: 42,
  orderStatus: 'confirmed',
  paymentStatus: 'paid',
  currency: 'GBP',
  deliveryCountry: 'GB',
  customer: { name: 'Alice <script>', email: 'alice@example.com' },
  vatRateBp: 2000,
  coupon: { code: 'FURNITURE20', percentageBp: 2000, category: 'furniture' },
  items: [
    {
      productId: 'prod-oak-desk',
      productName: 'Oak Writing Desk',
      category: 'furniture',
      unitPriceMinor: 34900,
      quantity: 1,
      subtotalMinor: 34900,
      discountMinor: 6980,
      netMinor: 27920,
      vatMinor: 5584,
      totalMinor: 33504,
    },
  ],
  totals: { subtotalMinor: 34900, discountMinor: 6980, netMinor: 27920, vatMinor: 5584, totalMinor: 33504 },
  createdAt: '2026-12-10T10:00:00.000Z',
  expiresAt: '2026-12-10T10:10:00.000Z',
  paidAt: '2026-12-10T10:01:00.000Z',
  expiredAt: null,
  refundedAt: null,
  availableActions: ['refund'],
  paymentInProgress: false,
  paymentAttempts: [],
  refund: null,
  notifications: [],
  events: [],
};

describe('formatting helpers', () => {
  it.each([
    [2000, '20%'],
    [2300, '23%'],
    [1250, '12.5%'],
    [3333, '33.33%'],
    [10000, '100%'],
  ])('formats %i bp as %s', (bp, expected) => {
    expect(formatPercentBp(bp)).toBe(expected);
  });

  it('formats money in the order currency', () => {
    expect(formatMoney(93502, 'GBP')).toBe('£935.02');
    expect(formatMoney(3500, 'EUR')).toBe('€35.00');
  });
});

describe('renderOrderConfirmation', () => {
  const email = renderOrderConfirmation(order);

  it('names the order in the subject', () => {
    expect(email.subject).toBe('Order #42 confirmed');
  });

  it('contains products, quantities, discount, VAT and total (brief §7.3)', () => {
    for (const body of [email.text, email.html]) {
      expect(body).toContain('Oak Writing Desk');
      expect(body).toContain('£349.00');
      expect(body).toContain('FURNITURE20, 20%');
      expect(body).toContain('−£69.80');
      expect(body).toContain('VAT (20%, GB)');
      expect(body).toContain('£55.84');
      expect(body).toContain('£335.04');
    }
  });

  it('escapes user-controlled values in HTML', () => {
    expect(email.html).toContain('Alice &lt;script&gt;');
    expect(email.html).not.toContain('<script>');
  });

  it('omits the discount line when there is no discount', () => {
    const plain = renderOrderConfirmation({
      ...order,
      coupon: null,
      items: [{ ...order.items[0]!, discountMinor: 0, netMinor: 34900 }],
      totals: { subtotalMinor: 34900, discountMinor: 0, netMinor: 34900, vatMinor: 6980, totalMinor: 41880 },
    });
    expect(plain.text).not.toContain('Discount');
  });
});

describe('renderRefundConfirmation', () => {
  const refunded: OrderDetailDto = {
    ...order,
    orderStatus: 'refunded',
    paymentStatus: 'refunded',
    availableActions: [],
    refund: {
      status: 'succeeded',
      amountMinor: 33504,
      attempts: 1,
      lastError: null,
      providerReference: 'sim_ref_1',
      requestedAt: '2026-12-10T11:00:00.000Z',
      completedAt: '2026-12-10T11:00:02.000Z',
    },
  };
  const email = renderRefundConfirmation(refunded);

  it('names the order in the subject', () => {
    expect(email.subject).toBe('Refund for order #42 completed');
  });

  it('states the full amount paid and the refunded items', () => {
    for (const body of [email.text, email.html]) {
      expect(body).toContain('£335.04');
      expect(body).toContain('1 × Oak Writing Desk');
    }
  });

  it('escapes user-controlled values in HTML', () => {
    expect(email.html).toContain('Alice &lt;script&gt;');
    expect(email.html).not.toContain('<script>');
  });
});
