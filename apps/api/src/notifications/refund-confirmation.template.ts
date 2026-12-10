import type { OrderDetailDto } from '../orders/order.mapper';
import { escapeHtml, formatMoney, type RenderedEmail } from './order-confirmation.template';

/**
 * Refund confirmation email. Like the order confirmation, it is built only from the order
 * snapshot: the amount refunded is exactly the total the customer paid.
 */
export function renderRefundConfirmation(order: OrderDetailDto): RenderedEmail {
  const amount = formatMoney(order.refund?.amountMinor ?? order.totals.totalMinor, order.currency);
  const subject = `Refund for order #${order.orderNumber} completed`;

  const text = [
    `Hi ${order.customer.name},`,
    '',
    `Your refund for order #${order.orderNumber} has been processed.`,
    `Amount refunded: ${amount} to your original payment method.`,
    '',
    'Refunded items:',
    ...order.items.map((i) => `${i.quantity} × ${i.productName}`),
    '',
    'Depending on your bank, it can take a few working days for the money to appear on your statement.',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html><body style="font-family: Arial, sans-serif; color: #222">
<p>Hi ${escapeHtml(order.customer.name)},</p>
<p>Your refund for order <strong>#${order.orderNumber}</strong> has been processed.</p>
<p>Amount refunded: <strong>${amount}</strong> to your original payment method.</p>
<p>Refunded items:</p>
<ul>
${order.items.map((i) => `  <li>${i.quantity} × ${escapeHtml(i.productName)}</li>`).join('\n')}
</ul>
<p style="color: #666; font-size: 12px">Depending on your bank, it can take a few working days for the money to appear on your statement.</p>
</body></html>`;

  return { subject, text, html };
}
