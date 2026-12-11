/**
 * Response shapes of the Orders API (apps/api: order.mapper.ts, catalog.controller.ts,
 * customers.controller.ts, orders.service.ts). Kept by hand for this assessment; in a real
 * project they would be generated from an OpenAPI document or a shared contracts package.
 */

export type Currency = 'GBP' | 'EUR';
export type Country = 'GB' | 'IE';
export type Category = 'furniture' | 'electronics';

export type OrderStatus = 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
export type PaymentStatus = 'pending' | 'failed' | 'paid' | 'expired' | 'refund_pending' | 'refunded';
export type OrderAction = 'pay' | 'refund';

export interface CustomerProfile {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  vatRateBp: number;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  coupons: {
    code: string;
    percentageBp: number;
    category: Category | null;
    availability: 'available' | 'reserved' | 'used' | 'expired';
  }[];
}

export type StockStatus = 'in_stock' | 'low_stock' | 'backorder' | 'out_of_stock';

export interface CatalogProduct {
  id: string;
  name: string;
  shortDescription: string;
  category: Category | null;
  currency: Currency;
  priceMinor: number | null;
  stockStatus: StockStatus;
  maxQuantity: number | null;
  available: boolean;
}

export interface Totals {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface CouponSnapshot {
  code: string;
  percentageBp: number;
  category: Category | null;
}

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface OrderInput {
  email: string;
  items: CartItem[];
  couponCode?: string | null;
}

export interface Quote {
  customer: { name: string; email: string; deliveryCountry: Country };
  currency: Currency;
  vatRateBp: number;
  coupon: CouponSnapshot | null;
  items: {
    productId: string;
    productName: string;
    category: Category | null;
    unitPriceMinor: number;
    quantity: number;
    discountApplied: boolean;
    subtotalMinor: number;
    discountMinor: number;
    netMinor: number;
    vatMinor: number;
    totalMinor: number;
  }[];
  totals: Totals;
}

export interface OrderSummary {
  id: string;
  orderNumber: number;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  customerEmail: string;
  totalMinor: number;
  itemCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface OrderLine {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface OrderDetail {
  id: string;
  orderNumber: number;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  deliveryCountry: Country;
  customer: { name: string; email: string };
  vatRateBp: number;
  coupon: CouponSnapshot | null;
  items: OrderLine[];
  totals: Totals;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  expiredAt: string | null;
  refundedAt: string | null;
  availableActions: OrderAction[];
  /** Another payment attempt (e.g. in another tab) is with the provider right now. */
  paymentInProgress: boolean;
  paymentAttempts: {
    id: string;
    outcome: 'succeeded' | 'failed';
    failureReason: string | null;
    amountMinor: number;
    providerReference: string | null;
    createdAt: string;
  }[];
  refund: {
    status: 'pending' | 'succeeded' | 'failed';
    amountMinor: number;
    attempts: number;
    lastError: string | null;
    providerReference: string | null;
    requestedAt: string;
    completedAt: string | null;
  } | null;
  notifications: {
    type: 'order_confirmation' | 'refund_confirmation';
    recipient: string;
    status: 'pending' | 'sent' | 'failed';
    attempts: number;
    lastError: string | null;
    sentAt: string | null;
  }[];
  events: { type: string; fromStatus: string | null; toStatus: string | null; createdAt: string; metadata: unknown }[];
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
