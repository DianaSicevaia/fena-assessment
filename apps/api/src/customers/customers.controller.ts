import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { DomainError } from '../common/errors';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { percentToBasisPoints } from '../orders/domain/money';
import type { Country, Currency, ProductCategory } from '../orders/domain/types';
import { vatRateFor } from '../orders/domain/vat';
import { PrismaService } from '../prisma/prisma.service';

const lookupQuerySchema = z.object({ email: z.string().trim().toLowerCase().max(254).pipe(z.email()) });

export type CouponAvailability = 'available' | 'reserved' | 'used' | 'expired';

export interface CustomerProfileDto {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  vatRateBp: number;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  coupons: { code: string; percentageBp: number; category: ProductCategory | null; availability: CouponAvailability }[];
}

/**
 * Read-only customer profile for the storefront: the currency and delivery country decide
 * the prices and VAT shown before anything is in the cart. Customers themselves are managed
 * by another module.
 *
 * There is no authentication in this assessment, so the email acts as the identity, as it
 * does for ordering. In production this would be "GET /me" behind a session.
 */
@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('lookup')
  async lookup(@Query(new ZodValidationPipe(lookupQuerySchema)) query: { email: string }): Promise<CustomerProfileDto> {
    const customer = await this.prisma.customer.findUnique({
      where: { email: query.email },
      include: { discountCoupons: { orderBy: { code: 'asc' } } },
    });
    if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer is registered with this email address');

    return {
      name: customer.name,
      email: customer.email,
      deliveryCountry: customer.deliveryCountry,
      orderCurrency: customer.orderCurrency,
      vatRateBp: vatRateFor(customer.deliveryCountry),
      completedOrdersCount: customer.completedOrdersCount,
      abandonedOrdersCount: customer.abandonedOrdersCount,
      coupons: customer.discountCoupons.map((c) => ({
        code: c.code,
        percentageBp: percentToBasisPoints(c.discountPercentage.toString()),
        category: c.category,
        availability: c.redeemedByOrderId
          ? 'used'
          : c.reservedByOrderId
            ? 'reserved'
            : c.expired
              ? 'expired'
              : 'available',
      })),
    };
  }
}
