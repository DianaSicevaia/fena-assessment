// Domain types are plain string unions. They are structurally identical to the Prisma
// enums, so domain code stays free of persistence imports.

export type Country = 'GB' | 'IE';
export type Currency = 'GBP' | 'EUR';
export type ProductCategory = 'furniture' | 'electronics';

export type OrderStatus = 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
export type PaymentStatus = 'pending' | 'failed' | 'paid' | 'expired' | 'refund_pending' | 'refunded';
