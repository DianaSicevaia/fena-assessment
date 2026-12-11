import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CatalogProduct, CustomerProfile, OrderInput, Quote } from '../api/types';
import { mockApi, orderFixture, renderRoute, type RecordedRequest } from '../test/utils';
import { ShopPage } from './ShopPage';

const profile: CustomerProfile = {
  name: 'Alice Morgan',
  email: 'alice@example.com',
  deliveryCountry: 'GB',
  orderCurrency: 'GBP',
  vatRateBp: 2000,
  completedOrdersCount: 0,
  abandonedOrdersCount: 0,
  coupons: [
    { code: 'FURNITURE20', percentageBp: 2000, category: 'furniture', availability: 'available' },
    { code: 'SPRING15', percentageBp: 1500, category: null, availability: 'expired' },
  ],
};

const product = (p: Partial<CatalogProduct> & { id: string; name: string }): CatalogProduct => ({
  shortDescription: 'Desc',
  category: 'furniture',
  currency: 'GBP',
  priceMinor: 34900,
  stockStatus: 'in_stock',
  maxQuantity: 12,
  available: true,
  ...p,
});

const products = [
  product({ id: 'prod-oak-desk', name: 'Oak Writing Desk' }),
  product({ id: 'prod-sofa', name: 'Three-Seat Sofa', stockStatus: 'out_of_stock', maxQuantity: 0, available: false }),
];

/** Server-side pricing stand-in: 20% off furniture when FURNITURE20 is applied. */
function quoteFor(input: OrderInput): Quote {
  const qty = input.items[0]!.quantity;
  const subtotal = 34900 * qty;
  const discount = input.couponCode === 'FURNITURE20' ? subtotal / 5 : 0;
  const net = subtotal - discount;
  const vat = net / 5;
  return {
    customer: { name: 'Alice Morgan', email: 'alice@example.com', deliveryCountry: 'GB' },
    currency: 'GBP',
    vatRateBp: 2000,
    coupon: discount ? { code: 'FURNITURE20', percentageBp: 2000, category: 'furniture' } : null,
    items: [
      {
        productId: 'prod-oak-desk',
        productName: 'Oak Writing Desk',
        category: 'furniture',
        unitPriceMinor: 34900,
        quantity: qty,
        discountApplied: discount > 0,
        subtotalMinor: subtotal,
        discountMinor: discount,
        netMinor: net,
        vatMinor: vat,
        totalMinor: net + vat,
      },
    ],
    totals: { subtotalMinor: subtotal, discountMinor: discount, netMinor: net, vatMinor: vat, totalMinor: net + vat },
  };
}

function setup() {
  const requests = mockApi((req: RecordedRequest) => {
    if (req.path.startsWith('/customers/lookup')) return { body: profile };
    if (req.path === '/products?currency=GBP') return { body: { data: products } };
    if (req.path === '/orders/quote') {
      const input = req.body as OrderInput;
      if (input.couponCode === 'SPRING15') {
        return { status: 422, body: { error: { code: 'COUPON_EXPIRED', message: 'expired', details: { couponCode: 'SPRING15' } } } };
      }
      return { body: quoteFor(input) };
    }
    if (req.method === 'POST' && req.path === '/orders') return { status: 201, body: orderFixture() };
    return undefined;
  });
  renderRoute(<ShopPage profile={profile} />, { path: '/', url: '/', email: profile.email });
  return requests;
}

const cart = () => within(screen.getByRole('complementary', { name: 'Your cart' }));

describe('ShopPage', () => {
  it('lists products in the customer currency and blocks unavailable ones', async () => {
    setup();
    expect(await screen.findByText('Oak Writing Desk')).toBeInTheDocument();
    expect(screen.getByText(/Prices in GBP, excluding VAT\. VAT 20% for delivery to GB/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Three-Seat Sofa to cart' })).toBeDisabled();
  });

  it('shows totals calculated by the server, including VAT and the coupon discount', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));

    expect(await cart().findByText('£418.80')).toBeInTheDocument(); // 349.00 + 20% VAT

    await userEvent.click(cart().getByRole('button', { name: /FURNITURE20/ }));
    expect(await cart().findByText('−£69.80')).toBeInTheDocument();
    expect(cart().getByText('£335.04')).toBeInTheDocument();
  });

  it('reports a rejected coupon next to the field and recalculates without it', async () => {
    const requests = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));
    await cart().findByText('£418.80');

    await userEvent.type(cart().getByLabelText('Coupon code'), 'spring15');
    await userEvent.click(cart().getByRole('button', { name: 'Apply' }));

    expect(await cart().findByRole('alert')).toHaveTextContent('This coupon has expired.');
    await waitFor(() => expect(cart().getByRole('button', { name: /Place order — £418\.80/ })).toBeEnabled());
    expect(requests.filter((r) => r.path === '/orders/quote').map((r) => (r.body as OrderInput).couponCode)).toContain('SPRING15');
  });

  it('places the order with an Idempotency-Key and opens the order page', async () => {
    const requests = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));
    const placeOrder = await cart().findByRole('button', { name: /Place order — £418\.80/ });
    await waitFor(() => expect(placeOrder).toBeEnabled());

    await userEvent.click(placeOrder);

    expect(await screen.findByText('navigated away')).toBeInTheDocument();
    const create = requests.find((r) => r.method === 'POST' && r.path === '/orders')!;
    expect(create.body).toEqual({ email: 'alice@example.com', items: [{ productId: 'prod-oak-desk', quantity: 1 }], couponCode: null });
    expect(create.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(localStorage.getItem('fena.cart.alice@example.com')!)).toEqual([]);
  });

  it('applies a coupon picked right after another was rejected (the old error is not applied to it)', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Add Oak Writing Desk to cart' }));
    await cart().findByText('£418.80');
    const furnitureChip = cart().getByRole('button', { name: /FURNITURE20/ });
    await userEvent.type(cart().getByLabelText('Coupon code'), 'spring15');
    await userEvent.click(cart().getByRole('button', { name: 'Apply' }));
    await screen.findAllByText('This coupon has expired.');

    // Synchronously, within the 250 ms debounce: the error on screen is still SPRING15's.
    fireEvent.click(furnitureChip);

    expect(await cart().findByText('−£69.80')).toBeInTheDocument();
    expect(cart().getByLabelText('Coupon code')).toHaveValue('FURNITURE20');
    expect(cart().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('removes only the ordered items from the cart, keeping unavailable ones for later', async () => {
    localStorage.setItem(
      'fena.cart.alice@example.com',
      JSON.stringify([
        { productId: 'prod-oak-desk', quantity: 1 },
        { productId: 'prod-sofa', quantity: 1 },
      ]),
    );
    const requests = setup();
    const placeOrder = await cart().findByRole('button', { name: /Place order — £418\.80/ });
    await waitFor(() => expect(placeOrder).toBeEnabled());

    await userEvent.click(placeOrder);

    expect(await screen.findByText('navigated away')).toBeInTheDocument();
    expect(requests.find((r) => r.method === 'POST' && r.path === '/orders')!.body).toMatchObject({
      items: [{ productId: 'prod-oak-desk', quantity: 1 }],
    });
    expect(JSON.parse(localStorage.getItem('fena.cart.alice@example.com')!)).toEqual([{ productId: 'prod-sofa', quantity: 1 }]);
  });
});
