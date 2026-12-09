import { Controller, Get, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { Currency } from '../orders/domain/types';
import { currencyQuerySchema } from '../orders/orders.schemas';
import { PrismaService } from '../prisma/prisma.service';

const LOW_STOCK_THRESHOLD = 5;

export type StockStatus = 'in_stock' | 'low_stock' | 'backorder' | 'out_of_stock';

export interface CatalogProductDto {
  id: string;
  name: string;
  shortDescription: string;
  category: 'furniture' | 'electronics' | null;
  currency: Currency;
  /** Net price (excl. VAT) in minor units; null when not sold in this currency. */
  priceMinor: number | null;
  stockStatus: StockStatus;
  /** Max quantity orderable right now; null = unlimited (backorderable). */
  maxQuantity: number | null;
  available: boolean;
}

/**
 * Read-only product listing for the storefront. Product management itself belongs to
 * another module; this exposes only what ordering needs. Exact stock levels are not
 * disclosed beyond a "low stock" hint.
 */
@Controller('products')
export class CatalogController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(currencyQuerySchema)) query: { currency: Currency },
  ): Promise<{ data: CatalogProductDto[] }> {
    const products = await this.prisma.product.findMany({ orderBy: { name: 'asc' } });

    const data = products.map((p): CatalogProductDto => {
      const priceMinor = query.currency === 'GBP' ? p.priceGbpMinor : p.priceEurMinor;
      const stockStatus: StockStatus =
        p.inStock > 0
          ? p.inStock <= LOW_STOCK_THRESHOLD
            ? 'low_stock'
            : 'in_stock'
          : p.allowSellingWhenOutOfStock
            ? 'backorder'
            : 'out_of_stock';
      const maxQuantity = p.allowSellingWhenOutOfStock ? null : Math.max(p.inStock, 0);
      return {
        id: p.id,
        name: p.name,
        shortDescription: p.shortDescription,
        category: p.category,
        currency: query.currency,
        priceMinor,
        stockStatus,
        maxQuantity,
        available: priceMinor !== null && stockStatus !== 'out_of_stock',
      };
    });

    return { data };
  }
}
