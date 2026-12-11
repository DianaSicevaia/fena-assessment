import type { Db } from '../common/db';

/**
 * Puts the quantities of the given orders back into stock (expiry and refund).
 *
 * The product rows are locked in id order first, the same order that order creation
 * uses when it reserves stock, so the two can never deadlock. `COLLATE "C"` compares
 * bytes, like `compareLockOrder` (the database's default collation would not).
 */
/**
 * The one order in which product rows are locked, everywhere: byte order of the UTF-8 id,
 * identical to Postgres `ORDER BY id COLLATE "C"`.
 */
export function compareLockOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export async function releaseStock(tx: Db, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM products
     WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY(CAST(${orderIds} AS uuid[])))
     ORDER BY id COLLATE "C"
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
