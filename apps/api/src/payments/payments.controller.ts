import { Body, Controller, Headers, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { OrderDetailDto } from '../orders/order.mapper';
import { idempotencyKeySchema } from '../orders/orders.schemas';
import { PaymentsService } from './payments.service';

const paymentAttemptSchema = z.object({ outcome: z.enum(['success', 'failure']) });

@Controller('orders/:id/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Simulated payment attempt. A declined payment is a valid business result, not an
   * HTTP error: the attempt is recorded (201) and the order shows payment status `failed`.
   */
  @Post()
  async create(
    @Param('id') orderId: string,
    @Body(new ZodValidationPipe(paymentAttemptSchema)) body: z.infer<typeof paymentAttemptSchema>,
    @Headers('idempotency-key') rawIdempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderDetailDto> {
    const { order, created } = await this.payments.attempt(orderId, body.outcome, idempotencyKeySchema.parse(rawIdempotencyKey));
    res.status(created ? 201 : 200);
    return order;
  }
}
