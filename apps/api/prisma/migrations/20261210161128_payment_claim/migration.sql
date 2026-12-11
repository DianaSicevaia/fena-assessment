-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "payment_claim_expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "payment_claim_id" UUID;

-- Hand-written: a payment claim is an id plus its expiry, never one without the other.
ALTER TABLE "orders"
  ADD CONSTRAINT orders_payment_claim_complete
    CHECK ((payment_claim_id IS NULL) = (payment_claim_expires_at IS NULL));
