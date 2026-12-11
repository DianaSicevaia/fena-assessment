import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import type { CatalogProduct, CustomerProfile, OrderInput } from './api/types';
import { mergeCarts, withItems } from './state/session';
import { mockApi, orderFixture, renderRoute, type RecordedRequest } from './test/utils';

const alice: CustomerProfile = {
  name: 'Alice Morgan',
  email: 'alice@example.com',
  deliveryCountry: 'GB',
  orderCurrency: 'GBP',
  vatRateBp: 2000,
  completedOrdersCount: 0,
  abandonedOrdersCount: 0,
  coupons: [],
};

const desk = (currency: 'GBP' | 'EUR'): CatalogProduct => ({
  id: 'prod-oak-desk',
  name: 'Oak Writing Desk',
  shortDescription: 'Desc',
  category: 'furniture',
  currency,
  priceMinor: currency === 'GBP' ? 34900 : 40900,
  stockStatus: 'in_stock',
  maxQuantity: 12,
  available: true,
});

const expiredOrder = orderFixture({
  orderStatus: 'cancelled',
  paymentStatus: 'expired',
  availableActions: [],
  expiredAt: new Date().toISOString(),
  coupon: { code: 'FURNITURE20', percentageBp: 2000, category: 'furniture' },
  items: [{ ...orderFixture().items[0]!, quantity: 2 }],
});

function setup({ url = '/', email }: { url?: string; email?: string } = {}) {
  const requests = mockApi((req: RecordedRequest) => {
    if (req.path === '/customers/lookup?email=alice%40example.com') return { body: alice };
    if (req.path.startsWith('/customers/lookup')) {
      return { status: 404, body: { error: { code: 'CUSTOMER_NOT_FOUND', message: 'not found' } } };
    }
    if (req.path === '/products?currency=GBP') return { body: { data: [desk('GBP')] } };
    if (req.path === `/orders/${expiredOrder.id}`) return { body: expiredOrder };
    if (req.path === '/products?currency=EUR') return { body: { data: [desk('EUR')] } };
    if (req.path === '/orders/quote') {
      const qty = (req.body as OrderInput).items[0]!.quantity;
      const net = 34900 * qty;
      return {
        body: {
          customer: { name: alice.name, email: alice.email, deliveryCountry: 'GB' },
          currency: 'GBP',
          vatRateBp: 2000,
          coupon: null,
          items: [],
          totals: { subtotalMinor: net, discountMinor: 0, netMinor: net, vatMinor: net / 5, totalMinor: net * 1.2 },
        },
      };
    }
    return undefined;
  });
  renderRoute(<App />, { path: '/*', url, email });
  return requests;
}

const cart = () => within(screen.getByRole('complementary', { name: 'Your cart' }));

describe('guest browsing', () => {
  it('shows the catalogue without an email and lets the guest switch the currency', async () => {
    const requests = setup();
    expect(await screen.findByText('Oak Writing Desk')).toBeInTheDocument();
    expect(screen.getByText('Browsing as guest')).toBeInTheDocument();
    expect(screen.getByText('£349.00')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'EUR' }));
    expect(await screen.findByText('€409.00')).toBeInTheDocument();
    expect(requests.some((r) => r.path.startsWith('/customers'))).toBe(false);
  });

  it('asks for the email only at checkout and keeps the cart', async () => {
    const requests = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add Oak Writing Desk to cart' }));

    expect(cart().getByText('£349.00 each')).toBeInTheDocument();
    expect(cart().queryByRole('button', { name: /Place order/ })).not.toBeInTheDocument();
    expect(requests.some((r) => r.path === '/orders/quote')).toBe(false); // nothing to price without a customer

    await userEvent.type(cart().getByLabelText('Email'), 'Alice@Example.com');
    await userEvent.click(cart().getByRole('button', { name: 'Go to checkout' }));

    expect(await screen.findByText(/Alice Morgan · GB · GBP/)).toBeInTheDocument();
    expect(cart().getByLabelText('Quantity')).toHaveTextContent('2');
    await waitFor(() => expect(cart().getByRole('button', { name: /Place order — £837\.60/ })).toBeEnabled());
    expect(JSON.parse(localStorage.getItem('fena.cart.alice@example.com')!)).toEqual([{ productId: 'prod-oak-desk', quantity: 2 }]);
    expect(localStorage.getItem('fena.cart.guest')).toBeNull();
  });

  it('keeps the guest session when the email is unknown', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));

    await userEvent.type(cart().getByLabelText('Email'), 'nobody@example.com');
    await userEvent.click(cart().getByRole('button', { name: 'Go to checkout' }));

    expect(await cart().findByRole('alert')).toHaveTextContent('We could not find a customer with this email address.');
    expect(screen.getByText('Browsing as guest')).toBeInTheDocument();
    expect(cart().getByLabelText('Quantity')).toHaveTextContent('1');
    expect(localStorage.getItem('fena.email')).toBeNull();
  });

  it('asks for the email before showing "My orders"', async () => {
    setup();
    await userEvent.click(await screen.findByRole('link', { name: 'My orders' }));
    expect(screen.getByRole('heading', { name: 'Your orders' })).toBeInTheDocument();
    expect(screen.getByText('Enter the email you ordered with to see your orders.')).toBeInTheDocument();
  });
});

describe('order again after expiry', () => {
  it('refills the cart with the same items and coupon and opens the shop', async () => {
    localStorage.setItem('fena.cart.alice@example.com', JSON.stringify([{ productId: 'prod-oak-desk', quantity: 1 }]));
    const requests = setup({ url: `/orders/${expiredOrder.id}`, email: 'alice@example.com' });

    await userEvent.click(await screen.findByRole('button', { name: 'Order these items again' }));

    expect(await screen.findByRole('heading', { name: 'Products' })).toBeInTheDocument();
    expect(cart().getByLabelText('Quantity')).toHaveTextContent('2'); // set to the order's quantity, not added
    expect(cart().getByLabelText('Coupon code')).toHaveValue('FURNITURE20');
    await waitFor(() => {
      const quote = requests.filter((r) => r.path === '/orders/quote').at(-1);
      expect(quote?.body).toEqual({ email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 2 }], couponCode: 'FURNITURE20' });
    });
    expect(requests.some((r) => r.method === 'POST' && r.path === '/orders')).toBe(false); // the customer still decides
  });

  it('applies the coupon once: it does not come back after signing out and in again', async () => {
    setup({ url: `/orders/${expiredOrder.id}`, email: 'alice@example.com' });
    await userEvent.click(await screen.findByRole('button', { name: 'Order these items again' }));
    expect(await cart().findByLabelText('Coupon code')).toHaveValue('FURNITURE20');

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));
    await userEvent.type(await cart().findByLabelText('Email'), 'alice@example.com');
    await userEvent.click(cart().getByRole('button', { name: 'Go to checkout' }));

    expect(await cart().findByLabelText('Coupon code')).toHaveValue('');
  });

  it("is not offered on someone else's order", async () => {
    expiredOrder.customer = { name: 'Other', email: 'other@example.com' };
    try {
      setup({ url: `/orders/${expiredOrder.id}`, email: 'alice@example.com' });
      expect(await screen.findByText(/Not paid within 10 minutes/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Order these items again' })).not.toBeInTheDocument();
    } finally {
      expiredOrder.customer = { name: 'Alice Morgan', email: 'alice@example.com' };
    }
  });
});

describe('withItems', () => {
  it('sets the given lines to their quantities and keeps the rest of the cart', () => {
    expect(
      withItems(
        [
          { productId: 'a', quantity: 5 },
          { productId: 'c', quantity: 1 },
        ],
        [
          { productId: 'a', quantity: 2 },
          { productId: 'b', quantity: 1 },
        ],
      ),
    ).toEqual([
      { productId: 'a', quantity: 2 },
      { productId: 'c', quantity: 1 },
      { productId: 'b', quantity: 1 },
    ]);
  });
});

describe('mergeCarts', () => {
  it('adds the guest items to the saved cart, summing the same product', () => {
    expect(
      mergeCarts(
        [{ productId: 'a', quantity: 1 }],
        [
          { productId: 'a', quantity: 2 },
          { productId: 'b', quantity: 1 },
        ],
      ),
    ).toEqual([
      { productId: 'a', quantity: 3 },
      { productId: 'b', quantity: 1 },
    ]);
  });
});
