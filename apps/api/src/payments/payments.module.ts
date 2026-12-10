import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { PaymentGateway, SimulatedPaymentGateway } from './payment-gateway';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [OrdersModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, { provide: PaymentGateway, useClass: SimulatedPaymentGateway }],
})
export class PaymentsModule {}
