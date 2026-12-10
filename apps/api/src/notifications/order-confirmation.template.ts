import type { OrderDetailDto } from '../orders/order.mapper';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat(currency === 'EUR' ? 'en-IE' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
}

export function formatPercentBp(bp: number): string {
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2).replace(/0$/, '')}%`;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * Order confirmation email. Built only from the order snapshot, so the email always
 * matches what the customer paid, even if catalogue prices have changed since.
 */
export function renderOrderConfirmation(order: OrderDetailDto): RenderedEmail {
  const money = (minor: number) => formatMoney(minor, order.currency);
  const vat = formatPercentBp(order.vatRateBp);
  const discountLabel = order.coupon ? `Discount (${order.coupon.code}, ${formatPercentBp(order.coupon.percentageBp)})` : 'Discount';

  const summary: [string, string][] = [
    ['Subtotal (excl. VAT)', money(order.totals.subtotalMinor)],
    ...(order.totals.discountMinor > 0 ? [[discountLabel, `−${money(order.totals.discountMinor)}`] as [string, string]] : []),
    ['Net', money(order.totals.netMinor)],
    [`VAT (${vat}, ${order.deliveryCountry})`, money(order.totals.vatMinor)],
    ['Total paid', money(order.totals.totalMinor)],
  ];

  const subject = `Order #${order.orderNumber} confirmed`;

  const text = [
    `Hi ${order.customer.name},`,
    '',
    `Thank you for your order. Payment has been received and order #${order.orderNumber} is confirmed.`,
    '',
    ...order.items.map(
      (i) => `${i.quantity} × ${i.productName} @ ${money(i.unitPriceMinor)} = ${money(i.subtotalMinor)}` +
        (i.discountMinor > 0 ? ` (−${money(i.discountMinor)})` : ''),
    ),
    '',
    ...summary.map(([label, value]) => `${label}: ${value}`),
    '',
    `Delivery country: ${order.deliveryCountry}`,
  ].join('\n');

  const rows = order.items
    .map(
      (i) => `<tr>
  <td>${escapeHtml(i.productName)}</td>
  <td align="right">${i.quantity}</td>
  <td align="right">${money(i.unitPriceMinor)}</td>
  <td align="right">${i.discountMinor > 0 ? `−${money(i.discountMinor)}` : '—'}</td>
  <td align="right">${money(i.netMinor)}</td>
</tr>`,
    )
    .join('\n');

  const html = `<!DOCTYPE html>
<html><body style="font-family: Arial, sans-serif; color: #222">
<p>Hi ${escapeHtml(order.customer.name)},</p>
<p>Thank you for your order. Payment has been received and order <strong>#${order.orderNumber}</strong> is confirmed.</p>
<table cellpadding="6" style="border-collapse: collapse; width: 100%; max-width: 640px">
<thead><tr style="border-bottom: 1px solid #ccc">
  <th align="left">Product</th><th align="right">Qty</th><th align="right">Unit price</th><th align="right">Discount</th><th align="right">Net</th>
</tr></thead>
<tbody>
${rows}
</tbody>
</table>
<table cellpadding="4" style="margin-top: 12px">
${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td align="right">${value}</td></tr>`).join('\n')}
</table>
<p style="color: #666; font-size: 12px">Prices shown excluding VAT; VAT charged at the standard rate for ${order.deliveryCountry}.</p>
</body></html>`;

  return { subject, text, html };
}
