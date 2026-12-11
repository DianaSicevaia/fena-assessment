import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { vi } from 'vitest';
import type { OrderDetail } from '../api/types';
import { SessionProvider } from '../state/session';

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Handler = (req: RecordedRequest) => { status?: number; body?: unknown } | undefined;

/** Stubs fetch with a route handler and records every request the UI makes. */
export function mockApi(handler: Handler) {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const req: RecordedRequest = {
        method: init.method ?? 'GET',
        path: url.replace(/^\/api/, ''),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        headers: (init.headers ?? {}) as Record<string, string>,
      };
      requests.push(req);
      const res = handler(req) ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: `No mock for ${req.method} ${req.path}` } } };
      return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
        status: res.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return requests;
}

export function renderRoute(element: ReactNode, { path, url, email }: { path: string; url: string; email?: string }) {
  if (email) localStorage.setItem('fena.email', email);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <SessionProvider>
          <Routes>
            <Route path={path} element={element} />
            <Route path="*" element={<p>navigated away</p>} />
          </Routes>
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

export function orderFixture(overrides: Partial<OrderDetail> = {}): OrderDetail {
  const created = Date.now() - 60_000;
  return {
    id: '11111111-1111-4111-8111-111111111111',
    orderNumber: 7,
    orderStatus: 'pending_payment',
    paymentStatus: 'pending',
    currency: 'GBP',
    deliveryCountry: 'GB',
    customer: { name: 'Alice Morgan', email: 'alice@example.com' },
    vatRateBp: 2000,
    coupon: null,
    items: [
      {
        productId: 'prod-oak-desk',
        productName: 'Oak Writing Desk',
        category: 'furniture',
        unitPriceMinor: 34900,
        quantity: 1,
        subtotalMinor: 34900,
        discountMinor: 0,
        netMinor: 34900,
        vatMinor: 6980,
        totalMinor: 41880,
      },
    ],
    totals: { subtotalMinor: 34900, discountMinor: 0, netMinor: 34900, vatMinor: 6980, totalMinor: 41880 },
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(created + 10 * 60_000).toISOString(),
    paidAt: null,
    expiredAt: null,
    refundedAt: null,
    availableActions: ['pay'],
    paymentInProgress: false,
    paymentAttempts: [],
    refund: null,
    notifications: [],
    events: [{ type: 'ORDER_CREATED', fromStatus: null, toStatus: 'pending', createdAt: new Date(created).toISOString(), metadata: null }],
    ...overrides,
  };
}
