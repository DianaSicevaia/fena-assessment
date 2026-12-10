import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { CartItem, CustomerProfile } from '../api/types';

/**
 * There is no authentication in this assessment: the customer is identified by email, as the
 * Orders API does. Anyone can browse and fill a cart as a guest; the email is asked for only
 * when it is needed (checkout, "My orders"). The chosen email and the carts (one per customer,
 * one for the guest) are kept in localStorage.
 */
interface Session {
  /** Email of a customer the API knows; null while browsing as a guest. */
  email: string | null;
  /** Looks the customer up and, if found, signs in and moves the guest cart into theirs. */
  signIn: (email: string) => Promise<CustomerProfile>;
  signOut: () => void;
  profile: UseQueryResult<CustomerProfile>;
  cart: CartItem[];
  setQuantity: (productId: string, quantity: number) => void;
  /** Sets these lines to these quantities, keeping the rest of the cart. */
  restoreItems: (items: CartItem[]) => void;
  clearCart: () => void;
}

const EMAIL_KEY = 'fena.email';
const GUEST = 'guest';
const cartKey = (owner: string) => `fena.cart.${owner}`;
const MAX_LINE_QUANTITY = 99;

const SessionContext = createContext<Session | null>(null);

function readCart(owner: string): CartItem[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(cartKey(owner)) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((i): i is CartItem => typeof i?.productId === 'string' && Number.isInteger(i?.quantity) && i.quantity > 0)
      : [];
  } catch {
    return [];
  }
}

/** Adds the guest's items to the customer's saved cart (same product → quantities add up). */
export function mergeCarts(own: CartItem[], guest: CartItem[]): CartItem[] {
  const merged = own.map((i) => ({ ...i }));
  for (const g of guest) {
    const existing = merged.find((i) => i.productId === g.productId);
    if (existing) existing.quantity = Math.min(existing.quantity + g.quantity, MAX_LINE_QUANTITY);
    else merged.push({ ...g });
  }
  return merged;
}

/**
 * Puts these lines in the cart with exactly these quantities (e.g. the items of an expired
 * order), keeping whatever else is already there. Not additive: pressing the button twice
 * must not double the quantities.
 */
export function withItems(current: CartItem[], items: CartItem[]): CartItem[] {
  const next = current.map((i) => ({ ...i }));
  for (const item of items) {
    const existing = next.find((i) => i.productId === item.productId);
    if (existing) existing.quantity = item.quantity;
    else next.push({ ...item });
  }
  return next;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string | null>(() => localStorage.getItem(EMAIL_KEY));
  const [cart, setCart] = useState<CartItem[]>(() => readCart(email ?? GUEST));

  const profile = useQuery({
    queryKey: ['customer', email],
    queryFn: () => api.lookupCustomer(email!),
    enabled: email !== null,
    retry: false,
  });

  useEffect(() => {
    localStorage.setItem(cartKey(email ?? GUEST), JSON.stringify(cart));
  }, [email, cart]);

  const signOut = useCallback(() => {
    localStorage.removeItem(EMAIL_KEY);
    setEmail(null);
    setCart(readCart(GUEST));
  }, []);

  // A remembered email the API no longer knows (e.g. the database was re-seeded): back to guest.
  useEffect(() => {
    if (email !== null && profile.isError) signOut();
  }, [email, profile.isError, signOut]);

  const signIn = useCallback(
    async (value: string) => {
      const normalised = value.trim().toLowerCase();
      // Throws CUSTOMER_NOT_FOUND for an unknown email: nothing changes then.
      const found = await queryClient.fetchQuery({
        queryKey: ['customer', normalised],
        queryFn: () => api.lookupCustomer(normalised),
        staleTime: 0,
      });
      const merged = mergeCarts(readCart(normalised), readCart(GUEST));
      localStorage.setItem(EMAIL_KEY, normalised);
      localStorage.removeItem(cartKey(GUEST));
      setCart(merged);
      setEmail(normalised);
      return found;
    },
    [queryClient],
  );

  const setQuantity = useCallback((productId: string, quantity: number) => {
    setCart((items) => {
      const rest = items.filter((i) => i.productId !== productId);
      if (quantity <= 0) return rest;
      const existing = items.findIndex((i) => i.productId === productId);
      const next = [...rest];
      next.splice(existing === -1 ? next.length : existing, 0, { productId, quantity });
      return next;
    });
  }, []);

  const clearCart = useCallback(() => setCart([]), []);

  const restoreItems = useCallback((items: CartItem[]) => setCart((current) => withItems(current, items)), []);

  const value = useMemo(
    () => ({ email, signIn, signOut, profile, cart, setQuantity, restoreItems, clearCart }),
    [email, signIn, signOut, profile, cart, setQuantity, restoreItems, clearCart],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}
