import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DomainError } from '../common/errors';
import { Prisma, type Customer, type DiscountCoupon } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { checkCouponEligibility } from './domain/coupon-eligibility';
import { percentToBasisPoints } from './domain/money';
import { INITIAL_ORDER_STATE } from './domain/order-state-machine';
import { priceOrder, type OrderTotals, type PricedLine } from './domain/pricing';
import type { Currency, ProductCategory } from './domain/types';
import { vatRateFor } from './domain/vat';
import { toOrderDetail, toOrderSummary, type OrderDetailDto, type OrderSummaryDto } from './order.mapper';
import { MAX_QUANTITY, type CreateOrderInput, type ListOrdersQuery } from './orders.schemas';

type Db = Prisma.TransactionClient;

interface DraftLine extends PricedLine {
  productName: string;
}

/** A fully validated and priced order that has not been persisted yet. */
interface OrderDraft {
  customer: Customer;
  currency: Currency;
  vatRateBp: number;
  coupon: { record: DiscountCoupon; percentageBp: number } | null;
  lines: DraftLine[];
  totals: OrderTotals;
}

export interface QuoteDto {
  customer: { name: string; email: string; deliveryCountry: Customer['deliveryCountry'] };
  currency: Currency;
  vatRateBp: number;
  coupon: { code: string; percentageBp: number; category: ProductCategory | null } | null;
  items: {
    productId: string;
    productName: string;
    category: ProductCategory | null;
    unitPriceMinor: number;
    quantity: number;
    discountApplied: boolean;
    subtotalMinor: number;
    discountMinor: number;
    netMinor: number;
    vatMinor: number;
    totalMinor: number;
  }[];
  totals: OrderTotals;
}

const ORDER_DETAIL_INCLUDE = {
  items: { orderBy: { productName: 'asc' } },
  events: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class OrdersService {
  private readonly paymentTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.paymentTtlMs = Number(config.get('ORDER_PAYMENT_TTL_SECONDS') ?? 600) * 1000;
  }

  /** Validates and prices a cart without side effects (checkout preview). */
  async quote(input: CreateOrderInput): Promise<QuoteDto> {
    const draft = await this.buildDraft(this.prisma, input);
    return {
      customer: { name: draft.customer.name, email: draft.customer.email, deliveryCountry: draft.customer.deliveryCountry },
      currency: draft.currency,
      vatRateBp: draft.vatRateBp,
      coupon: draft.coupon
        ? { code: draft.coupon.record.code, percentageBp: draft.coupon.percentageBp, category: draft.coupon.record.category }
        : null,
      items: draft.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        category: l.category,
        unitPriceMinor: l.unitPriceMinor,
        quantity: l.quantity,
        discountApplied: l.discountApplied,
        subtotalMinor: l.lineSubtotalMinor,
        discountMinor: l.lineDiscountMinor,
        netMinor: l.lineNetMinor,
        vatMinor: l.lineVatMinor,
        totalMinor: l.lineTotalMinor,
      })),
      totals: draft.totals,
    };
  }

  /**
   * Creates an order and reserves its stock and coupon in one transaction (docs/01 §3.4–3.5).
   * Retrying with the same Idempotency-Key returns the original order.
   */
  async create(input: CreateOrderInput, idempotencyKey?: string): Promise<{ order: OrderDetailDto; created: boolean }> {
    if (idempotencyKey) {
      const existing = await this.findByIdempotencyKey(idempotencyKey, input.email);
      if (existing) return { order: existing, created: false };
    }

    let orderId: string;
    try {
      orderId = await this.prisma.$transaction(async (tx) => {
        const draft = await this.buildDraft(tx, input);
        const id = randomUUID();
        // Use the database clock so expiry checks (also done in SQL) agree with it.
        const [{ now }] = (await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`) as [{ now: Date }];

        await this.reserveStock(tx, draft.lines);
        if (draft.coupon) await this.reserveCoupon(tx, draft.coupon.record.id, id);

        await tx.order.create({
          data: {
            id,
            customerId: draft.customer.id,
            customerEmail: draft.customer.email,
            customerName: draft.customer.name,
            deliveryCountry: draft.customer.deliveryCountry,
            currency: draft.currency,
            orderStatus: INITIAL_ORDER_STATE.orderStatus,
            paymentStatus: INITIAL_ORDER_STATE.paymentStatus,
            vatRateBp: draft.vatRateBp,
            couponId: draft.coupon?.record.id ?? null,
            couponCode: draft.coupon?.record.code ?? null,
            couponPercentageBp: draft.coupon?.percentageBp ?? null,
            couponCategory: draft.coupon?.record.category ?? null,
            ...draft.totals,
            createdAt: now,
            expiresAt: new Date(now.getTime() + this.paymentTtlMs),
            idempotencyKey: idempotencyKey ?? null,
            items: {
              create: draft.lines.map((l) => ({
                productId: l.productId,
                productName: l.productName,
                productCategory: l.category,
                unitPriceMinor: l.unitPriceMinor,
                quantity: l.quantity,
                lineSubtotalMinor: l.lineSubtotalMinor,
                lineDiscountMinor: l.lineDiscountMinor,
                lineNetMinor: l.lineNetMinor,
                lineVatMinor: l.lineVatMinor,
                lineTotalMinor: l.lineTotalMinor,
              })),
            },
            events: {
              create: {
                type: 'ORDER_CREATED',
                toStatus: INITIAL_ORDER_STATE.paymentStatus,
                createdAt: now,
                metadata: { couponCode: draft.coupon?.record.code ?? null, totalMinor: draft.totals.totalMinor },
              },
            },
          },
        });
        return id;
      });
    } catch (err) {
      // Two concurrent requests with the same key: the loser's transaction rolled back
      // (releasing its reservations); return the winner's order.
      if (idempotencyKey && isUniqueViolation(err)) {
        const existing = await this.findByIdempotencyKey(idempotencyKey, input.email);
        if (existing) return { order: existing, created: false };
      }
      throw err;
    }

    return { order: await this.getById(orderId), created: true };
  }

  async getById(id: string): Promise<OrderDetailDto> {
    if (!UUID_RE.test(id)) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
    const order = await this.prisma.order.findUnique({ where: { id }, include: ORDER_DETAIL_INCLUDE });
    if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
    return toOrderDetail(order);
  }

  async list(query: ListOrdersQuery): Promise<{ data: OrderSummaryDto[]; nextCursor: string | null }> {
    const rows = await this.prisma.order.findMany({
      where: query.email ? { customerEmail: query.email } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      include: { _count: { select: { items: true } } },
    });
    const page = rows.slice(0, query.limit);
    return {
      data: page.map(toOrderSummary),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  // ─── internals ────────────────────────────────────────────────────────────

  private async buildDraft(db: Db, input: CreateOrderInput): Promise<OrderDraft> {
    const items = mergeItems(input.items);

    const customer = await db.customer.findUnique({ where: { email: input.email } });
    if (!customer) {
      throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer is registered with this email address');
    }
    const currency = customer.orderCurrency;

    const products = await db.product.findMany({ where: { id: { in: items.map((i) => i.productId) } } });
    const byId = new Map(products.map((p) => [p.id, p]));

    const missing = items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
    if (missing.length > 0) {
      throw new DomainError('PRODUCT_NOT_FOUND', 'Some products do not exist', { productIds: missing });
    }

    const unpriced = products.filter((p) => (currency === 'GBP' ? p.priceGbpMinor : p.priceEurMinor) === null);
    if (unpriced.length > 0) {
      throw new DomainError('PRODUCT_NOT_AVAILABLE_IN_CURRENCY', `Some products are not sold in ${currency}`, {
        currency,
        productIds: unpriced.map((p) => p.id),
      });
    }

    // Early, user-friendly stock check listing every short line. The conditional
    // decrement in reserveStock() remains the authority under concurrency.
    const short = items
      .map((i) => ({ item: i, product: byId.get(i.productId)! }))
      .filter(({ item, product }) => !product.allowSellingWhenOutOfStock && product.inStock < item.quantity)
      .map(({ item, product }) => ({ productId: item.productId, requested: item.quantity, available: Math.max(product.inStock, 0) }));
    if (short.length > 0) {
      throw new DomainError('INSUFFICIENT_STOCK', 'Not enough stock for some products', { items: short });
    }

    const lines = items.map((i) => {
      const p = byId.get(i.productId)!;
      return {
        productId: p.id,
        productName: p.name,
        category: p.category,
        unitPriceMinor: (currency === 'GBP' ? p.priceGbpMinor : p.priceEurMinor)!,
        quantity: i.quantity,
      };
    });

    let coupon: OrderDraft['coupon'] = null;
    if (input.couponCode) {
      const record = await db.discountCoupon.findFirst({
        where: { customerId: customer.id, code: { equals: input.couponCode, mode: 'insensitive' } },
      });
      const percentageBp = record ? percentToBasisPoints(record.discountPercentage.toString()) : 0;
      const eligibility = checkCouponEligibility(
        record && { ...record, percentageBp },
        lines.map((l) => l.category),
      );
      if (!eligibility.eligible) {
        throw new DomainError(eligibility.reason, COUPON_MESSAGES[eligibility.reason], { couponCode: input.couponCode });
      }
      coupon = { record: record!, percentageBp };
    }

    const vatRateBp = vatRateFor(customer.deliveryCountry);
    const priced = priceOrder(lines, coupon && { percentageBp: coupon.percentageBp, category: coupon.record.category }, vatRateBp);
    const names = new Map(lines.map((l) => [l.productId, l.productName]));

    return {
      customer,
      currency,
      vatRateBp,
      coupon,
      lines: priced.lines.map((l) => ({ ...l, productName: names.get(l.productId)! })),
      totals: priced.totals,
    };
  }

  /** Atomic conditional decrement per product, in id order to avoid deadlocks. */
  private async reserveStock(tx: Db, lines: readonly DraftLine[]): Promise<void> {
    const sorted = [...lines].sort((a, b) => (a.productId < b.productId ? -1 : 1));
    for (const line of sorted) {
      const updated = await tx.$executeRaw`
        UPDATE products
           SET in_stock = in_stock - ${line.quantity}, updated_at = now()
         WHERE id = ${line.productId}
           AND (in_stock >= ${line.quantity} OR allow_selling_when_out_of_stock)`;
      if (updated === 0) {
        throw new DomainError('INSUFFICIENT_STOCK', 'Not enough stock for some products', {
          items: [{ productId: line.productId, requested: line.quantity }],
        });
      }
    }
  }

  /** Reserves a single-use coupon; fails if another order took it meanwhile. */
  private async reserveCoupon(tx: Db, couponId: string, orderId: string): Promise<void> {
    const { count } = await tx.discountCoupon.updateMany({
      where: { id: couponId, expired: false, reservedByOrderId: null, redeemedByOrderId: null },
      data: { reservedByOrderId: orderId },
    });
    if (count === 0) {
      throw new DomainError('COUPON_ALREADY_USED', COUPON_MESSAGES.COUPON_ALREADY_USED);
    }
  }

  private async findByIdempotencyKey(key: string, email: string): Promise<OrderDetailDto | null> {
    const order = await this.prisma.order.findUnique({ where: { idempotencyKey: key }, include: ORDER_DETAIL_INCLUDE });
    if (!order) return null;
    if (order.customerEmail !== email) {
      throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    return toOrderDetail(order);
  }
}

const COUPON_MESSAGES = {
  COUPON_NOT_FOUND: 'This coupon code is not valid for your account',
  COUPON_EXPIRED: 'This coupon has expired',
  COUPON_ALREADY_USED: 'This coupon has already been used',
  COUPON_INVALID: 'This coupon is not valid',
  COUPON_NOT_APPLICABLE: 'This coupon does not apply to any product in your order',
} as const;

/** Merges duplicate product lines; the merged quantity must still respect the limit. */
function mergeItems(items: CreateOrderInput['items']): CreateOrderInput['items'] {
  const merged = new Map<string, number>();
  for (const { productId, quantity } of items) merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  const over = [...merged].filter(([, q]) => q > MAX_QUANTITY).map(([productId]) => productId);
  if (over.length > 0) {
    throw new DomainError('VALIDATION_ERROR', `Quantity per product cannot exceed ${MAX_QUANTITY}`, { productIds: over });
  }
  return [...merged].map(([productId, quantity]) => ({ productId, quantity }));
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
