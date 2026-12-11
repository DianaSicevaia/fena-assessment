import { Prisma } from '../generated/prisma/client';

export type Db = Prisma.TransactionClient;

/**
 * Current database time, read when called (`clock_timestamp()`, not `now()`: inside a
 * transaction `now()` is frozen at the transaction start, which can be before a lock wait).
 * Take it after locking when it decides something, e.g. whether a payment window is still open.
 */
export async function dbNow(db: Db): Promise<Date> {
  const rows = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return rows[0]!.now;
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
