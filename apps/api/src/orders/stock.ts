import type { Db } from '../common/db';

/**
 * Puts the quantities of the given orders back into stock (expiry and refund).
 *
 * The product rows are locked in id order first, the same order that order creation
 * uses when it reserves stock, so the two can never deadlock.
 */
export async function releaseStock(tx: Db, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM products
     WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY(CAST(${orderIds} AS uuid[])))
     ORDER BY id
       FOR UPDATE`;
  await tx.$executeRaw`
    UPDATE products p
       SET in_stock = p.in_stock + r.qty, updated_at = now()
      FROM (SELECT product_id, SUM(quantity)::int AS qty
              FROM order_items
             WHERE order_id = ANY(CAST(${orderIds} AS uuid[]))
             GROUP BY product_id) r
     WHERE p.id = r.product_id`;
}
