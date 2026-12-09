import { z } from 'zod';

export const MAX_LINES = 50;
export const MAX_QUANTITY = 99;

export const orderItemSchema = z.object({
  productId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});

export const createOrderSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  items: z.array(orderItemSchema).min(1).max(MAX_LINES),
  couponCode: z
    .string()
    .trim()
    .max(50)
    .nullish()
    .transform((v) => (v ? v : null)),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const idempotencyKeySchema = z.string().trim().min(8).max(100).optional();

export const listOrdersQuerySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

export const currencyQuerySchema = z.object({
  currency: z.enum(['GBP', 'EUR']).default('GBP'),
});
