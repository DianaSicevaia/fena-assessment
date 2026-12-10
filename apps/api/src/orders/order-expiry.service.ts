import { Injectable, Logger } from '@nestjs/common';
import type { Db } from '../common/db';
import { PrismaService } from '../prisma/prisma.service';
import { sourcePaymentStatuses, targetState } from './domain/order-state-machine';

interface ExpiredRow {
  id: string;
  customerId: string;
  fromStatus: string;
}

/**
 * Expires orders whose payment window has elapsed and releases their reservations
 * (docs/01 §5). Safe to run concurrently on many worker instances and idempotent:
 * rows are claimed with FOR UPDATE SKIP LOCKED and re-checked by the WHERE clause, and
 * a crashed run simply leaves the orders for the next tick.
 */
@Injectable()
export class OrderExpiryService {
  private readonly logger = new Logger(OrderExpiryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Expires every due order, in batches. Returns the number of orders expired. */
  async expireDue(batchSize = 100): Promise<number> {
    let total = 0;
    for (;;) {
      const expired = await this.prisma.$transaction((tx) => this.expireBatch(tx, batchSize));
      total += expired;
      if (expired < batchSize) break;
    }
    if (total > 0) this.logger.log(`Expired ${total} unpaid order(s)`);
    return total;
  }

  private async expireBatch(tx: Db, limit: number): Promise<number> {
    const from = [...sourcePaymentStatuses('EXPIRE')];
    const to = targetState('EXPIRE');

    // Claim and transition in one statement. Rows locked by an in-flight payment are
    // skipped; if that payment fails to commit they are picked up on the next tick.
    const rows = await tx.$queryRaw<ExpiredRow[]>`
      WITH due AS (
        SELECT id, payment_status
          FROM orders
         WHERE payment_status = ANY(CAST(${from} AS "PaymentStatus"[]))
           AND expires_at <= now()
         ORDER BY expires_at
         LIMIT ${limit}
           FOR UPDATE SKIP LOCKED
      )
      UPDATE orders o
         SET payment_status = CAST(${to.paymentStatus} AS "PaymentStatus"),
             order_status   = CAST(${to.orderStatus} AS "OrderStatus"),
             expired_at     = now(),
             updated_at     = now(),
             version        = o.version + 1
        FROM due
       WHERE o.id = due.id
      RETURNING o.id, o.customer_id AS "customerId", due.payment_status::text AS "fromStatus"`;

    if (rows.length === 0) return 0;
    const ids = rows.map((r) => r.id);

    // Release stock. Lock the products in id order first, the same order order creation
    // uses, so the two can never deadlock.
    await tx.$queryRaw`
      SELECT id FROM products
       WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY(CAST(${ids} AS uuid[])))
       ORDER BY id
         FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE products p
         SET in_stock = p.in_stock + r.qty, updated_at = now()
        FROM (SELECT product_id, SUM(quantity)::int AS qty
                FROM order_items
               WHERE order_id = ANY(CAST(${ids} AS uuid[]))
               GROUP BY product_id) r
       WHERE p.id = r.product_id`;

    // Release coupons held by these orders so the customer can use them again.
    await tx.discountCoupon.updateMany({ where: { reservedByOrderId: { in: ids } }, data: { reservedByOrderId: null } });

    // abandonedOrdersCount += 1 per expired order (customers updated in id order).
    const perCustomer = new Map<string, number>();
    for (const r of rows) perCustomer.set(r.customerId, (perCustomer.get(r.customerId) ?? 0) + 1);
    for (const [customerId, count] of [...perCustomer].sort(([a], [b]) => (a < b ? -1 : 1))) {
      await tx.customer.update({ where: { id: customerId }, data: { abandonedOrdersCount: { increment: count } } });
    }

    await tx.orderEvent.createMany({
      data: rows.map((r) => ({ orderId: r.id, type: 'EXPIRED', fromStatus: r.fromStatus, toStatus: to.paymentStatus })),
    });

    return rows.length;
  }
}
