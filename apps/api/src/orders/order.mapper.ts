import type {
  EmailNotification,
  Order,
  OrderEvent,
  OrderItem,
  PaymentAttempt,
  Prisma,
  Refund,
} from '../generated/prisma/client';
import { availableActions, type OrderAction } from './domain/order-state-machine';

export const ORDER_DETAIL_INCLUDE = {
  items: { orderBy: { productName: 'asc' } },
  events: { orderBy: { createdAt: 'asc' } },
  paymentAttempts: { orderBy: { createdAt: 'desc' } },
  emailNotifications: { orderBy: { createdAt: 'asc' } },
  refund: true,
} satisfies Prisma.OrderInclude;

export type OrderWithRelations = Order & {
  items: OrderItem[];
  events: OrderEvent[];
  paymentAttempts: PaymentAttempt[];
  emailNotifications: EmailNotification[];
  refund: Refund | null;
};

export interface OrderLineDto {
  productId: string;
  productName: string;
  category: string | null;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface OrderTotalsDto {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface OrderSummaryDto {
  id: string;
  orderNumber: number;
  orderStatus: Order['orderStatus'];
  paymentStatus: Order['paymentStatus'];
  currency: Order['currency'];
  customerEmail: string;
  totalMinor: number;
  itemCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface OrderDetailDto extends Omit<OrderSummaryDto, 'customerEmail' | 'totalMinor' | 'itemCount'> {
  deliveryCountry: Order['deliveryCountry'];
  customer: { name: string; email: string };
  vatRateBp: number;
  coupon: { code: string; percentageBp: number; category: string | null } | null;
  items: OrderLineDto[];
  totals: OrderTotalsDto;
  paidAt: string | null;
  expiredAt: string | null;
  refundedAt: string | null;
  availableActions: OrderAction[];
  /** A payment attempt is with the provider; "pay" is unavailable until it finishes. */
  paymentInProgress: boolean;
  paymentAttempts: {
    id: string;
    outcome: PaymentAttempt['outcome'];
    failureReason: string | null;
    amountMinor: number;
    providerReference: string | null;
    createdAt: string;
  }[];
  refund: {
    status: Refund['status'];
    amountMinor: number;
    attempts: number;
    lastError: string | null;
    providerReference: string | null;
    requestedAt: string;
    completedAt: string | null;
  } | null;
  notifications: {
    type: EmailNotification['type'];
    recipient: string;
    status: EmailNotification['status'];
    attempts: number;
    lastError: string | null;
    sentAt: string | null;
  }[];
  events: { type: string; fromStatus: string | null; toStatus: string | null; createdAt: string; metadata: unknown }[];
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toOrderSummary(order: Order & { _count: { items: number } }): OrderSummaryDto {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    customerEmail: order.customerEmail,
    totalMinor: order.totalMinor,
    itemCount: order._count.items,
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
  };
}

export function toOrderDetail(order: OrderWithRelations, now: Date = new Date()): OrderDetailDto {
  const paymentInProgress = order.paymentClaimExpiresAt !== null && order.paymentClaimExpiresAt > now;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    deliveryCountry: order.deliveryCountry,
    customer: { name: order.customerName, email: order.customerEmail },
    vatRateBp: order.vatRateBp,
    coupon:
      order.couponCode && order.couponPercentageBp !== null
        ? { code: order.couponCode, percentageBp: order.couponPercentageBp, category: order.couponCategory }
        : null,
    items: order.items.map((i) => ({
      productId: i.productId,
      productName: i.productName,
      category: i.productCategory,
      unitPriceMinor: i.unitPriceMinor,
      quantity: i.quantity,
      subtotalMinor: i.lineSubtotalMinor,
      discountMinor: i.lineDiscountMinor,
      netMinor: i.lineNetMinor,
      vatMinor: i.lineVatMinor,
      totalMinor: i.lineTotalMinor,
    })),
    totals: {
      subtotalMinor: order.subtotalMinor,
      discountMinor: order.discountMinor,
      netMinor: order.netMinor,
      vatMinor: order.vatMinor,
      totalMinor: order.totalMinor,
    },
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paidAt: iso(order.paidAt),
    expiredAt: iso(order.expiredAt),
    refundedAt: iso(order.refundedAt),
    availableActions: availableActions(order, order.expiresAt, now).filter((a) => a !== 'pay' || !paymentInProgress),
    paymentInProgress,
    paymentAttempts: order.paymentAttempts.map((a) => ({
      id: a.id,
      outcome: a.outcome,
      failureReason: a.failureReason,
      amountMinor: a.amountMinor,
      providerReference: a.providerReference,
      createdAt: a.createdAt.toISOString(),
    })),
    refund: order.refund
      ? {
          status: order.refund.status,
          amountMinor: order.refund.amountMinor,
          attempts: order.refund.attempts,
          lastError: order.refund.lastError,
          providerReference: order.refund.providerReference,
          requestedAt: order.refund.requestedAt.toISOString(),
          completedAt: iso(order.refund.completedAt),
        }
      : null,
    notifications: order.emailNotifications.map((n) => ({
      type: n.type,
      recipient: n.recipient,
      status: n.status,
      attempts: n.attempts,
      lastError: n.lastError,
      sentAt: iso(n.sentAt),
    })),
    events: order.events.map((e) => ({
      type: e.type,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      createdAt: e.createdAt.toISOString(),
      metadata: e.metadata,
    })),
  };
}
