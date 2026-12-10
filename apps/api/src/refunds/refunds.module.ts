import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

/** API side of refunds: accepts the request. The provider is called by the worker. */
@Module({
  imports: [OrdersModule],
  controllers: [RefundsController],
  providers: [RefundsService],
})
export class RefundsModule {}
