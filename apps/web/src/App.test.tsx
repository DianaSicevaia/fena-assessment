import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import type { CatalogProduct, CustomerProfile, OrderInput } from './api/types';
import { mergeCarts } from './state/session';
import { mockApi, renderRoute, type RecordedRequest } from './test/utils';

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

function setup() {
  const requests = mockApi((req: RecordedRequest) => {
    if (req.path === '/customers/lookup?email=alice%40example.com') return { body: alice };
    if (req.path.startsWith('/customers/lookup')) {
      return { status: 404, body: { error: { code: 'CUSTOMER_NOT_FOUND', message: 'not found' } } };
    }
    if (req.path === '/products?currency=GBP') return { body: { data: [desk('GBP')] } };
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
  renderRoute(<App />, { path: '/*', url: '/' });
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
