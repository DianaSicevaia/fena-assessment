import type { ReactNode } from 'react';
import { NavLink, Route, Routes } from 'react-router';
import type { CustomerProfile } from './api/types';
import { SignIn } from './components/SignIn';
import { Loading } from './components/ui';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { ShopPage } from './pages/ShopPage';
import { useSession } from './state/session';

export function App() {
  const { email, profile, cart, signOut } = useSession();
  const itemCount = cart.reduce((sum, i) => sum + i.quantity, 0);
  const customer = email !== null && profile.isSuccess ? profile.data : null;
  // A remembered email is being looked up: wait instead of flashing the guest view.
  const resolving = email !== null && profile.isPending;

  /** Pages with personal data need the email; the shop does not. */
  const customerOnly = (page: (c: CustomerProfile) => ReactNode, title: string, why: string) =>
    customer ? (
      page(customer)
    ) : (
      <SignIn title={title}>{why}</SignIn>
    );

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <NavLink to="/" className="brand">
            Fena Shop
          </NavLink>
          <nav className="nav">
            <NavLink to="/" end>
              Shop{itemCount > 0 && <span className="count">{itemCount}</span>}
            </NavLink>
            <NavLink to="/orders">My orders</NavLink>
          </nav>
          <div className="whoami">
            {customer ? (
              <>
                <span>
                  {customer.name} · {customer.deliveryCountry} · {customer.orderCurrency}
                </span>
                <button type="button" className="link-button" onClick={signOut}>
                  Sign out
                </button>
              </>
            ) : (
              !resolving && <span>Browsing as guest</span>
            )}
          </div>
        </div>
      </header>
      <main className="container">
        {resolving ? (
          <Loading />
        ) : (
          <Routes>
            <Route path="/" element={<ShopPage profile={customer} />} />
            <Route
              path="/orders"
              element={customerOnly(
                (c) => <OrdersPage email={c.email} />,
                'Your orders',
                'Enter the email you ordered with to see your orders.',
              )}
            />
            <Route
              path="/orders/:id"
              element={customerOnly(() => <OrderPage />, 'Your order', 'Enter the email you ordered with to open this order.')}
            />
            <Route path="*" element={<p>Page not found.</p>} />
          </Routes>
        )}
      </main>
    </>
  );
}
