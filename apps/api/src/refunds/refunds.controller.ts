import { Controller, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { OrderDetailDto } from '../orders/order.mapper';
import { RefundsService } from './refunds.service';

@Controller('orders/:id/refund')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /**
   * Requests a full refund. Processing is asynchronous, hence `202 Accepted` with the order
   * in `refund_pending`. Repeating the request while the refund is pending or completed
   * returns `200` with the current state; an order that is not paid gives `409 INVALID_STATE`.
   */
  @Post()
  async create(@Param('id') orderId: string, @Res({ passthrough: true }) res: Response): Promise<OrderDetailDto> {
    const { order, created } = await this.refunds.request(orderId);
    res.status(created ? 202 : 200);
    return order;
  }
}
