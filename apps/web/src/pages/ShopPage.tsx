import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import type { CatalogProduct, Currency, CustomerProfile, StockStatus } from '../api/types';
import { CartPanel, GuestCartPanel } from '../components/CartPanel';
import { Badge, ErrorMessage, Loading } from '../components/ui';
import { formatMoney, formatPercentBp, type Tone } from '../lib/format';
import { useSession } from '../state/session';

/** Stable reference while loading (a new [] on every render would re-trigger the quote). */
const NO_PRODUCTS: CatalogProduct[] = [];

const STOCK: Record<StockStatus, { label: string; tone: Tone }> = {
  in_stock: { label: 'In stock', tone: 'success' },
  low_stock: { label: 'Only a few left', tone: 'warning' },
  backorder: { label: 'Available to order', tone: 'info' },
  out_of_stock: { label: 'Out of stock', tone: 'neutral' },
};

const CURRENCIES: Currency[] = ['GBP', 'EUR'];
const GUEST_CURRENCY_KEY = 'fena.guestCurrency';

function readGuestCurrency(): Currency {
  const saved = localStorage.getItem(GUEST_CURRENCY_KEY);
  return CURRENCIES.find((c) => c === saved) ?? 'GBP';
}

/**
 * Catalogue and cart, open to everyone. A guest picks the display currency; a known customer
 * always sees their own order currency, because that is what the order is charged in.
 */
export function ShopPage({ profile }: { profile: CustomerProfile | null }) {
  const [guestCurrency, setGuestCurrency] = useState<Currency>(readGuestCurrency);
  const currency = profile?.orderCurrency ?? guestCurrency;
  const products = useQuery({
    queryKey: ['products', currency],
    queryFn: () => api.products(currency),
  });
  const list = products.data?.data ?? NO_PRODUCTS;

  const chooseCurrency = (c: Currency) => {
    localStorage.setItem(GUEST_CURRENCY_KEY, c);
    setGuestCurrency(c);
  };

  return (
    <div className="shop">
      <section aria-labelledby="catalogue-heading">
        <div className="section-head">
          <h1 id="catalogue-heading">Products</h1>
          {profile ? (
            <p className="muted">
              Prices in {profile.orderCurrency}, excluding VAT. VAT {formatPercentBp(profile.vatRateBp)} for delivery to{' '}
              {profile.deliveryCountry} is added at checkout.
            </p>
          ) : (
            <div className="guest-note">
              <p className="muted">
                Prices excluding VAT. VAT, coupons and the order currency depend on the customer and are shown at checkout.
              </p>
              <div className="segmented" role="group" aria-label="Currency">
                {CURRENCIES.map((c) => (
                  <button key={c} type="button" aria-pressed={c === currency} onClick={() => chooseCurrency(c)}>
                    {c}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {products.isPending && <Loading />}
        {products.isError && <ErrorMessage error={products.error} onRetry={() => void products.refetch()} />}
        {products.data && (
          <ul className="product-grid">
            {products.data.data.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </ul>
        )}
      </section>
      {profile ? <CartPanel profile={profile} products={list} /> : <GuestCartPanel products={list} />}
    </div>
  );
}

function ProductCard({ product }: { product: CatalogProduct }) {
  const { cart, setQuantity } = useSession();
  const inCart = cart.find((i) => i.productId === product.id)?.quantity ?? 0;
  const max = product.maxQuantity ?? 99;
  const stock = STOCK[product.stockStatus];

  return (
    <li className={`card product ${product.available ? '' : 'product-unavailable'}`}>
      <div className={`product-art product-art-${product.category ?? 'general'}`} aria-hidden>
        {monogram(product.name)}
      </div>
      <div className="product-body">
        <div className="product-top">
          {product.category ? <span className="tag">{product.category}</span> : <span className="tag tag-muted">general</span>}
          {product.priceMinor === null ? (
            <Badge tone="neutral">Not sold in {product.currency}</Badge>
          ) : (
            <Badge tone={stock.tone}>{stock.label}</Badge>
          )}
        </div>
        <h3>{product.name}</h3>
        <p className="muted product-desc">{product.shortDescription}</p>
        <div className="product-bottom">
          <span className="price">{product.priceMinor !== null ? formatMoney(product.priceMinor, product.currency) : '—'}</span>
          <button
            type="button"
            className="btn"
            disabled={!product.available || inCart >= max}
            onClick={() => setQuantity(product.id, inCart + 1)}
            aria-label={`Add ${product.name} to cart`}
          >
            {inCart > 0 ? `Add another (${inCart})` : 'Add to cart'}
          </button>
        </div>
      </div>
    </li>
  );
}

/** Two-letter placeholder instead of product photos (none in the data): "Oak Writing Desk" → "OW". */
function monogram(name: string): string {
  return name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z0-9]/.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}
