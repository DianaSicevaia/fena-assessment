import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { OrderDetailDto, OrderSummaryDto } from './order.mapper';
import {
  createOrderSchema,
  idempotencyKeySchema,
  listOrdersQuerySchema,
  type CreateOrderInput,
  type ListOrdersQuery,
} from './orders.schemas';
import { OrdersService, type QuoteDto } from './orders.service';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post('quote')
  @HttpCode(200)
  quote(@Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderInput): Promise<QuoteDto> {
    return this.orders.quote(body);
  }

  /** 201 for a new order, 200 when an Idempotency-Key replay returns the existing one. */
  @Post()
  async create(
    @Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderInput,
    @Headers('idempotency-key') rawIdempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderDetailDto> {
    const idempotencyKey = idempotencyKeySchema.parse(rawIdempotencyKey);
    const { order, created } = await this.orders.create(body, idempotencyKey);
    res.status(created ? 201 : 200);
    return order;
  }

  @Get()
  list(
    @Query(new ZodValidationPipe(listOrdersQuerySchema)) query: ListOrdersQuery,
  ): Promise<{ data: OrderSummaryDto[]; nextCursor: string | null }> {
    return this.orders.list(query);
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<OrderDetailDto> {
    return this.orders.getById(id);
  }
}
