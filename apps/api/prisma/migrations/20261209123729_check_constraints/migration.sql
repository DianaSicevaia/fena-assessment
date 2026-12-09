-- Hand-written: invariants Prisma's schema language cannot express.
-- They are a safety net behind the application logic, not a replacement for it.

-- customers
ALTER TABLE customers
  ADD CONSTRAINT customers_email_lowercase CHECK (email = lower(btrim(email))),
  ADD CONSTRAINT customers_completed_orders_count_non_negative CHECK (completed_orders_count >= 0),
  ADD CONSTRAINT customers_abandoned_orders_count_non_negative CHECK (abandoned_orders_count >= 0);

-- discount_coupons
ALTER TABLE discount_coupons
  ADD CONSTRAINT discount_coupons_percentage_range CHECK (discount_percentage > 0 AND discount_percentage <= 100),
  ADD CONSTRAINT discount_coupons_not_reserved_and_redeemed
    CHECK (reserved_by_order_id IS NULL OR redeemed_by_order_id IS NULL),
  ADD CONSTRAINT discount_coupons_redeemed_consistent
    CHECK ((redeemed_by_order_id IS NULL) = (redeemed_at IS NULL));

-- products
ALTER TABLE products
  ADD CONSTRAINT products_price_gbp_non_negative CHECK (price_gbp_minor IS NULL OR price_gbp_minor >= 0),
  ADD CONSTRAINT products_price_eur_non_negative CHECK (price_eur_minor IS NULL OR price_eur_minor >= 0);
-- Note: in_stock >= 0 is NOT enforced here because it depends on
-- allow_selling_when_out_of_stock, which the product module may toggle at any time.
-- The conditional decrement in the order service enforces it at reservation time.

-- orders
ALTER TABLE orders
  ADD CONSTRAINT orders_amounts_non_negative CHECK (
    subtotal_minor >= 0 AND discount_minor >= 0 AND net_minor >= 0 AND vat_minor >= 0 AND total_minor >= 0
  ),
  ADD CONSTRAINT orders_net_equals_subtotal_minus_discount CHECK (net_minor = subtotal_minor - discount_minor),
  ADD CONSTRAINT orders_total_equals_net_plus_vat CHECK (total_minor = net_minor + vat_minor),
  ADD CONSTRAINT orders_vat_rate_range CHECK (vat_rate_bp >= 0 AND vat_rate_bp <= 10000),
  ADD CONSTRAINT orders_coupon_percentage_range CHECK (
    coupon_percentage_bp IS NULL OR (coupon_percentage_bp > 0 AND coupon_percentage_bp <= 10000)
  ),
  ADD CONSTRAINT orders_email_lowercase CHECK (customer_email = lower(customer_email)),
  ADD CONSTRAINT orders_expires_after_created CHECK (expires_at > created_at),
  -- order and payment statuses may only appear in the combinations defined in docs/01 §4.2
  ADD CONSTRAINT orders_status_combination CHECK (
       (order_status = 'pending_payment' AND payment_status IN ('pending', 'failed'))
    OR (order_status = 'confirmed'       AND payment_status IN ('paid', 'refund_pending'))
    OR (order_status = 'cancelled'       AND payment_status = 'expired')
    OR (order_status = 'refunded'        AND payment_status = 'refunded')
  );

-- order_items
ALTER TABLE order_items
  ADD CONSTRAINT order_items_quantity_range CHECK (quantity BETWEEN 1 AND 99),
  ADD CONSTRAINT order_items_amounts_non_negative CHECK (
    unit_price_minor >= 0 AND line_subtotal_minor >= 0 AND line_discount_minor >= 0
    AND line_net_minor >= 0 AND line_vat_minor >= 0 AND line_total_minor >= 0
  ),
  ADD CONSTRAINT order_items_subtotal CHECK (line_subtotal_minor = unit_price_minor * quantity),
  ADD CONSTRAINT order_items_net CHECK (line_net_minor = line_subtotal_minor - line_discount_minor),
  ADD CONSTRAINT order_items_total CHECK (line_total_minor = line_net_minor + line_vat_minor);

-- payment_attempts / refunds / email_notifications
ALTER TABLE payment_attempts
  ADD CONSTRAINT payment_attempts_amount_non_negative CHECK (amount_minor >= 0);

ALTER TABLE refunds
  ADD CONSTRAINT refunds_amount_non_negative CHECK (amount_minor >= 0),
  ADD CONSTRAINT refunds_attempts_non_negative CHECK (attempts >= 0);

ALTER TABLE email_notifications
  ADD CONSTRAINT email_notifications_attempts_non_negative CHECK (attempts >= 0);
