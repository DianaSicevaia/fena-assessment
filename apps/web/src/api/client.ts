import type {
  CatalogProduct,
  Currency,
  CustomerProfile,
  OrderDetail,
  OrderInput,
  OrderSummary,
  Page,
  Quote,
} from './types';

const BASE = '/api';

/** Business error returned by the API: `{ error: { code, message, details } }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Difference between the server clock and this browser's clock, from the `Date` header of
 * the latest response. The payment countdown uses server time, so a wrong local clock
 * cannot show "2 minutes left" for an order the server already considers expired.
 */
let serverOffsetMs = 0;
export const serverNow = (): number => Date.now() + serverOffsetMs;

async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check that the API is running and try again.');
  }

  const date = res.headers.get('date');
  if (date) {
    const server = Date.parse(date);
    if (!Number.isNaN(server)) serverOffsetMs = server - Date.now();
  }

  const text = await res.text();
  const json: unknown = text ? safeParse(text) : undefined;
  if (!res.ok) {
    const error = (json as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | undefined)?.error;
    throw new ApiError(res.status, error?.code ?? 'HTTP_ERROR', error?.message ?? `Request failed (${res.status})`, error?.details);
  }
  return json as T;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const s = search.toString();
  return s ? `?${s}` : '';
};

export const api = {
  lookupCustomer: (email: string) => request<CustomerProfile>('GET', `/customers/lookup${qs({ email })}`),
  products: (currency: Currency) => request<{ data: CatalogProduct[] }>('GET', `/products${qs({ currency })}`),
  quote: (input: OrderInput) => request<Quote>('POST', '/orders/quote', input),
  createOrder: (input: OrderInput, idempotencyKey: string) =>
    request<OrderDetail>('POST', '/orders', input, { 'Idempotency-Key': idempotencyKey }),
  listOrders: (email: string, cursor?: string) =>
    request<Page<OrderSummary>>('GET', `/orders${qs({ email, cursor, limit: 10 })}`),
  order: (id: string) => request<OrderDetail>('GET', `/orders/${encodeURIComponent(id)}`),
  pay: (id: string, outcome: 'success' | 'failure', idempotencyKey: string) =>
    request<OrderDetail>('POST', `/orders/${encodeURIComponent(id)}/payments`, { outcome }, { 'Idempotency-Key': idempotencyKey }),
  refund: (id: string) => request<OrderDetail>('POST', `/orders/${encodeURIComponent(id)}/refund`),
};
