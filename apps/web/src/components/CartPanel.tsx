import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { ReorderState } from '../pages/OrderPage';
import { api, ApiError } from '../api/client';
import type { CartItem, CatalogProduct, CustomerProfile, Quote } from '../api/types';
import { errorMessage, isCouponError, newIdempotencyKey } from '../lib/errors';
import { formatMoney, formatPercentBp } from '../lib/format';
import { useDebounced } from '../lib/useDebounced';
import { useSession } from '../state/session';
import { EmailForm } from './SignIn';
import { ErrorMessage } from './ui';

/**
 * Cart and checkout. Totals always come from the server (`POST /orders/quote`), so the price,
 * discount and VAT shown are exactly what `POST /orders` will charge: the browser never
 * computes money itself.
 */
export function CartPanel({ profile, products }: { profile: CustomerProfile; products: CatalogProduct[] }) {
  const { email, cart, setQuantity } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  // Memoised so that the debounced quote input only changes when the cart really changes.
  const orderable = useMemo(() => cart.filter((i) => byId.get(i.productId)?.available), [cart, byId]);

  // "Order these items again" on an expired order brings its coupon along (released on expiry,
  // so normally usable again; if not, the quote rejects it and it is reported like a typed one).
  // It is taken once: the browser keeps history state across reloads and Back, so it is
  // cleared right away, or a removed coupon would come back (even for another customer).
  const [reorderCoupon] = useState(() => (location.state as Partial<ReorderState> | null)?.couponCode ?? null);
  const [couponInput, setCouponInput] = useState(reorderCoupon ?? '');
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(reorderCoupon);
  useEffect(() => {
    if ((location.state as Partial<ReorderState> | null)?.couponCode !== undefined) {
      void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
    }
  }, [location, navigate]);
  const [couponError, setCouponError] = useState<string | null>(null);

  const current = useMemo(() => ({ email: email!, items: orderable, couponCode: appliedCoupon }), [email, orderable, appliedCoupon]);
  const input = useDebounced(current, 250);
  const quote = useQuery({
    queryKey: ['quote', input],
    queryFn: () => api.quote(input),
    enabled: input.items.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });

  // A rejected coupon is reported next to the field and the totals are recalculated without it.
  // Only when the failed quote was for this very coupon: right after switching coupons the
  // error on screen still belongs to the previous (debounced) one.
  useEffect(() => {
    if (appliedCoupon && input.couponCode === appliedCoupon && quote.isError && isCouponError(quote.error)) {
      setCouponError(errorMessage(quote.error));
      setAppliedCoupon(null);
    }
  }, [quote.isError, quote.error, appliedCoupon, input.couponCode]);

  // One Idempotency-Key per checkout: clicking "Place order" again after a lost response
  // returns the same order instead of creating a second one. A changed cart is a new checkout.
  const idempotencyKey = useRef<string | null>(null);
  useEffect(() => {
    idempotencyKey.current = null;
  }, [cart, appliedCoupon]);

  const placeOrder = useMutation({
    mutationFn: () => {
      idempotencyKey.current ??= newIdempotencyKey();
      return api.createOrder(current, idempotencyKey.current);
    },
    onSuccess: (order) => {
      queryClient.setQueryData(['order', order.id], order);
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['customer'] });
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      // Only what was ordered leaves the cart; unavailable lines stay for later.
      order.items.forEach((i) => setQuantity(i.productId, 0));
      setAppliedCoupon(null);
      void navigate(`/orders/${order.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_STOCK') void queryClient.invalidateQueries({ queryKey: ['products'] });
      if (isCouponError(err)) void queryClient.invalidateQueries({ queryKey: ['customer'] });
    },
  });

  const applyCoupon = (code: string) => {
    const trimmed = code.trim().toUpperCase();
    setCouponInput(trimmed);
    setCouponError(null);
    setAppliedCoupon(trimmed || null);
  };
  const onCouponSubmit = (e: FormEvent) => {
    e.preventDefault();
    applyCoupon(couponInput);
  };

  // "Place order" is enabled only when the totals on screen belong to the cart on screen.
  const quoteIsCurrent = quote.data !== undefined && !quote.isPlaceholderData && !quote.isFetching && input === current;
  const showQuoteError = quote.isError && !(isCouponError(quote.error) && appliedCoupon);

  return (
    <aside className="card cart" aria-labelledby="cart-heading">
      <h2 id="cart-heading">Your cart</h2>
      <div className="cart-content">
        {cart.length === 0 && <p className="muted">Your cart is empty. Add products to see the total with VAT.</p>}

        <CartLines
          products={products}
          byId={byId}
          price={(item) => {
            const line = quote.data?.items.find((l) => l.productId === item.productId);
            return {
              text: line ? formatMoney(line.subtotalMinor, quote.data!.currency) : '',
              couponApplied: line?.discountApplied ?? false,
            };
          }}
        />

        {orderable.length > 0 && (
          <>
            <form className="coupon" onSubmit={onCouponSubmit}>
              <label htmlFor="coupon">Coupon code</label>
              <div className="row">
                <input id="coupon" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder="e.g. WELCOME10" />
                {appliedCoupon ? (
                  <button type="button" className="btn" onClick={() => applyCoupon('')}>
                    Remove
                  </button>
                ) : (
                  <button type="submit" className="btn">
                    Apply
                  </button>
                )}
              </div>
              {couponError && (
                <p className="small danger-text" role="alert">
                  {couponError}
                </p>
              )}
              <CouponHints profile={profile} onPick={applyCoupon} />
            </form>

            {quote.data && <QuoteTotals quote={quote.data} stale={!quoteIsCurrent} />}
            {quote.isPending && quote.fetchStatus !== 'idle' && <p className="muted">Calculating…</p>}
            {showQuoteError && <ErrorMessage error={quote.error} />}
            {placeOrder.isError && <ErrorMessage error={placeOrder.error} />}

            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={!quoteIsCurrent || quote.isError || placeOrder.isPending}
              onClick={() => placeOrder.mutate()}
            >
              {placeOrder.isPending ? 'Placing order…' : `Place order${quote.data ? ` — ${formatMoney(quote.data.totals.totalMinor, quote.data.currency)}` : ''}`}
            </button>
            <p className="muted small">You will have 10 minutes to pay. Stock and your coupon are held for you until then.</p>
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * Cart for a guest. Without the customer the server cannot price the order (VAT depends on the
 * delivery country, coupons on the customer, the currency on both), so the guest sees catalogue
 * prices and is asked for the email at the moment it is needed: to check out.
 */
export function GuestCartPanel({ products }: { products: CatalogProduct[] }) {
  const { cart } = useSession();
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const hasOrderable = cart.some((i) => byId.get(i.productId)?.available);

  return (
    <aside className="card cart" aria-labelledby="cart-heading">
      <h2 id="cart-heading">Your cart</h2>
      <div className="cart-content">
        {cart.length === 0 && <p className="muted">Your cart is empty. Browse freely: an email is needed only to place the order.</p>}
        <CartLines
          products={products}
          byId={byId}
          price={(item) => {
            const p = byId.get(item.productId);
            return { text: p?.priceMinor != null ? `${formatMoney(p.priceMinor, p.currency)} each` : '', couponApplied: false };
          }}
        />
        {hasOrderable && (
          <section className="checkout-signin" aria-labelledby="checkout-signin-heading">
            <h3 id="checkout-signin-heading">Ready to order?</h3>
            <p className="muted small">
              Enter your email to see VAT, apply your coupons and place the order. Your cart stays as it is.
            </p>
            <EmailForm submitLabel="Go to checkout" />
          </section>
        )}
      </div>
    </aside>
  );
}

/** Cart lines with quantity controls, shared by the guest and the customer cart. */
function CartLines({
  products,
  byId,
  price,
}: {
  products: CatalogProduct[];
  byId: Map<string, CatalogProduct>;
  price: (item: CartItem) => { text: string; couponApplied: boolean };
}) {
  const { cart, setQuantity } = useSession();
  if (cart.length === 0) return null;
  // Before the catalogue arrives nothing is known to be unavailable.
  const unavailable = products.length > 0 ? cart.filter((i) => !byId.get(i.productId)?.available) : [];

  return (
    <>
      <ul className="cart-lines">
        {cart.map((item) => {
          const product = byId.get(item.productId);
          const ok = product?.available ?? false;
          const { text, couponApplied } = price(item);
          return (
            <li key={item.productId} className={ok ? '' : 'cart-line-unavailable'}>
              <div className="cart-line-name">
                <span>{product?.name ?? item.productId}</span>
                {!ok && products.length > 0 && <span className="small danger-text">Not available</span>}
                {couponApplied && <span className="small success-text">Coupon applied</span>}
              </div>
              <div className="qty">
                <button type="button" className="btn btn-small" aria-label={`Decrease ${product?.name ?? ''}`} onClick={() => setQuantity(item.productId, item.quantity - 1)}>
                  −
                </button>
                <span aria-label="Quantity">{item.quantity}</span>
                <button
                  type="button"
                  className="btn btn-small"
                  aria-label={`Increase ${product?.name ?? ''}`}
                  disabled={!ok || item.quantity >= (product?.maxQuantity ?? 99)}
                  onClick={() => setQuantity(item.productId, item.quantity + 1)}
                >
                  +
                </button>
              </div>
              <span className="cart-line-price">{text}</span>
            </li>
          );
        })}
      </ul>
      {unavailable.length > 0 && (
        <button type="button" className="link-button small" onClick={() => unavailable.forEach((i) => setQuantity(i.productId, 0))}>
          Remove unavailable items
        </button>
      )}
    </>
  );
}

function QuoteTotals({ quote, stale }: { quote: Quote; stale: boolean }) {
  const money = (minor: number) => formatMoney(minor, quote.currency);
  return (
    <dl className={`totals ${stale ? 'totals-stale' : ''}`} aria-busy={stale}>
      <dt>Subtotal (excl. VAT)</dt>
      <dd>{money(quote.totals.subtotalMinor)}</dd>
      {quote.coupon && (
        <>
          <dt>
            Discount {quote.coupon.code} ({formatPercentBp(quote.coupon.percentageBp)}
            {quote.coupon.category ? `, ${quote.coupon.category} only` : ''})
          </dt>
          <dd className="success-text">−{money(quote.totals.discountMinor)}</dd>
        </>
      )}
      <dt>
        VAT {formatPercentBp(quote.vatRateBp)} ({quote.customer.deliveryCountry})
      </dt>
      <dd>{money(quote.totals.vatMinor)}</dd>
      <dt className="total">Total</dt>
      <dd className="total">{money(quote.totals.totalMinor)}</dd>
    </dl>
  );
}

/** The customer's own coupons, so a reviewer does not need to know the seeded codes. */
function CouponHints({ profile, onPick }: { profile: CustomerProfile; onPick: (code: string) => void }) {
  if (profile.coupons.length === 0) return null;
  return (
    <div className="coupon-hints">
      <span className="small muted">Your coupons:</span>
      {profile.coupons.map((c) => (
        <button
          key={c.code}
          type="button"
          className={`chip ${c.availability === 'available' ? '' : 'chip-muted'}`}
          title={c.availability === 'available' ? 'Apply this coupon' : `This coupon is ${c.availability}`}
          onClick={() => onPick(c.code)}
        >
          {c.code} · {formatPercentBp(c.percentageBp)}
          {c.category ? ` ${c.category}` : ''}
          {c.availability !== 'available' && ` (${c.availability})`}
        </button>
      ))}
    </div>
  );
}
