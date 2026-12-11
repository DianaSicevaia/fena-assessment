# 01 — Orders Module: Domain & Data Design

Status: **implemented**. This document was written before any code to fix the domain model,
business rules and data schema, and kept up to date as the stages were built. The questions
raised for the Product Manager and their answers are in §9. Every assumption is marked **[A#]**
and summarised in the [README](../README.md#assumptions-and-limitations).

---

## 1. Scope

In scope: order creation (with coupon, VAT, stock), simulated payments, automatic
expiry after 10 minutes, order confirmation email, full refunds, order list/detail.

Out of scope (owned by other modules or by the brief): customer & product management,
authentication, partial refunds, fulfilment/shipping, real payment/email providers.

The Orders module **reads** customers and products and **writes** to them only where a
business rule requires it (stock levels, coupon usage, order counters).

---

## 2. Glossary

| Term | Meaning |
|---|---|
| Minor units | Integer amount in pence / cents. All money is stored and computed as integers. |
| Net | Amount excluding VAT (catalogue prices are net). |
| bp (basis points) | 1/100 of a percent. 20% = 2000 bp. Used to keep percentages integer. |
| Reservation | Stock and coupon held by an unpaid order until it is paid or expires. |
| Payment window | 10 minutes from order creation (`expires_at`). |

---

## 3. Business rules

### 3.1 Customer identification
- The customer is identified by **email** entered at checkout; lookup is
  case-insensitive and whitespace-trimmed. Unknown email → order is rejected (`404 CUSTOMER_NOT_FOUND`).
- **[A1]** No authentication exists, so the email is the only identity. Order details are
  addressed by an unguessable UUID; the order list is filtered by email. In production
  this sits behind auth (see production-readiness notes).

### 3.2 Currency, country and price
- Order currency = `customer.orderCurrency`; delivery country = `customer.deliveryCountry`.
  Both are copied onto the order (snapshot).
- **[A2]** Any country/currency combination is allowed (e.g. an IE customer paying in GBP):
  currency selects the price list, country selects the VAT rate.
- Unit price = `product.priceList[gbpMinor | eurMinor]`.
- **[A3]** A product with **no price in the customer's currency cannot be ordered** in that
  currency (`422 PRODUCT_NOT_AVAILABLE_IN_CURRENCY`). The catalogue shows it as unavailable
  for the selected currency.

### 3.3 Line items
- An order has 1..50 lines; quantity is an integer 1..99 per line.
- Duplicate product IDs in a request are merged into one line.
- **[A4]** Limits are sanity limits (also keep integer maths far below `2^53`), not business rules.

### 3.4 Stock
- **[A5] Stock is reserved at order creation**, not at payment. The 10-minute payment window
  exists precisely to bound how long stock is held; reserving at payment would allow two
  customers to pay for the last unit.
- Reservation is an atomic conditional decrement per product:
  ```sql
  UPDATE products
     SET in_stock = in_stock - $qty
   WHERE id = $id
     AND (in_stock >= $qty OR allow_selling_when_out_of_stock)
  ```
  0 rows updated → `409 INSUFFICIENT_STOCK` and the whole order transaction rolls back.
  Products are updated **in ascending id order** to avoid deadlocks between concurrent orders.
- **[A6]** For `allowSellingWhenOutOfStock = true`, stock may go **negative**; the negative value
  is the backordered quantity. This keeps release logic symmetric (always `+ qty`).
- Stock is **released** (`+ qty`) when the order expires and when it is refunded **[A7]**
  (no fulfilment exists, so a refunded order's goods are considered never shipped).
- A failed payment attempt does **not** release stock: the customer may retry within the window.

### 3.5 Discount coupons
- Coupons belong to a customer (`customer.discountCoupons`); the customer enters a **code**
  at checkout. At most **one coupon per order**.
- A coupon is eligible when **all** hold:
  1. it belongs to the ordering customer (match by code, case-insensitive);
  2. `expired = false`;
  3. it is not redeemed and not reserved by another unpaid order;
  4. `0 < discountPercentage <= 100`;
  5. if `category` is set, the order contains at least one product of that category.
- `category = null` → discount applies to every line; otherwise only to lines of that category.
- **[A8] Coupons are single-use.** Lifecycle mirrors stock:
  reserved at order creation → **redeemed** on successful payment → **released** on expiry.
- **[A9]** A refund does **not** reinstate the coupon (prevents reuse loops; PM to confirm).
- Ineligible coupon → order is rejected with a specific reason (`COUPON_NOT_FOUND`,
  `COUPON_EXPIRED`, `COUPON_ALREADY_USED`, `COUPON_NOT_APPLICABLE`) rather than silently ignored,
  so the customer sees why. The quote endpoint returns the same errors before submission.

### 3.6 VAT
- Standard rates **[A10]**: **GB 20%** (2000 bp), **IE 23%** (2300 bp). Kept in a config map
  (`VAT_RATES_BP`), and the applied rate is snapshotted onto the order so historic orders never
  change if a rate changes.
- VAT is charged on the **net amount after discount** (UK/IE treat a discount given at the
  point of sale as reducing the taxable amount).

### 3.7 Calculation and rounding
Per line, in integers:

```
line_subtotal = unit_price × quantity
line_discount = eligible ? roundHalfUp(line_subtotal × coupon_bp / 10000) : 0
line_net      = line_subtotal − line_discount
line_vat      = roundHalfUp(line_net × vat_bp / 10000)
line_total    = line_net + line_vat
```
Order totals are the **sums of line values** (`subtotal`, `discount`, `net`, `vat`, `total`).

- **[A11]** Rounding is per line, half-up. Lines therefore always add up exactly to the totals
  shown to the customer and in the email (HMRC and Revenue accept line-level rounding).
- **[A12]** Coupon percentages are converted to bp, so up to 2 decimal places are supported
  (e.g. 12.5%).
- **[A13]** A 100% coupon gives `total = 0`; the order still goes through the (simulated) payment step
  to keep one flow.

Worked example (GB, GBP, coupon 10% `furniture`):

| Line | Unit | Qty | Subtotal | Discount | Net | VAT 20% | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Chair (furniture) | 100.00 | 2 | 200.00 | 20.00 | 180.00 | 36.00 | 216.00 |
| Laptop (electronics) | 500.00 | 1 | 500.00 | 0.00 | 500.00 | 100.00 | 600.00 |
| **Order** | | | **700.00** | **20.00** | **680.00** | **136.00** | **816.00** |

### 3.8 Snapshots and immutability
An order copies everything needed to reproduce it: customer name/email, country, currency,
VAT rate, coupon code/percentage/category, and per line the product name, category and unit
price. **Monetary fields are immutable after creation**; only statuses and timestamps change.

### 3.9 Customer counters
- **[A14]** `completedOrdersCount += 1` on successful payment; `-= 1` on completed refund
  (a refunded order is no longer a completed purchase).
- **[A15]** `abandonedOrdersCount += 1` when an order expires unpaid.
- Counters are updated in the same transaction as the status change.

---

## 4. Status model

The brief asks for both **order** and **payment** status. They answer different questions:
*order status* — where the purchase is in its business lifecycle; *payment status* — what
happened to the money. Both are changed together, in one transaction, by a single state
machine function, so they cannot diverge.

### 4.1 Values

| Order status | Meaning |
|---|---|
| `pending_payment` | Created, stock/coupon reserved, awaiting payment |
| `confirmed` | Paid |
| `cancelled` | Payment window elapsed; reservations released |
| `refunded` | Fully refunded |

| Payment status | Meaning |
|---|---|
| `pending` | No attempt yet |
| `failed` | Last attempt failed; retry allowed until `expires_at` |
| `paid` | Payment succeeded |
| `expired` | Unpaid for 10 minutes (required by the brief) |
| `refund_pending` | Refund requested, being processed |
| `refunded` | Refund completed |

### 4.2 Transitions

```mermaid
stateDiagram-v2
    [*] --> pending : create order
    pending --> failed : attempt fails
    failed --> failed : attempt fails
    pending --> paid : attempt succeeds
    failed --> paid : attempt succeeds
    pending --> expired : now ≥ expires_at
    failed --> expired : now ≥ expires_at
    paid --> refund_pending : refund requested
    refund_pending --> refunded : provider confirms
    refund_pending --> paid : refund failed after retries
    expired --> [*]
    refunded --> [*]
```

| Event | Order status | Payment status | Side effects (same transaction) |
|---|---|---|---|
| Create | `pending_payment` | `pending` | reserve stock, reserve coupon, set `expires_at = created_at + 10 min` |
| Payment attempt fails | `pending_payment` | `failed` | record attempt |
| Payment attempt succeeds | `confirmed` | `paid` | record attempt, redeem coupon, `completed += 1`, outbox `OrderPaid` |
| Window elapses | `cancelled` | `expired` | release stock, release coupon, `abandoned += 1` |
| Refund requested | `confirmed` | `refund_pending` | create refund record, outbox `RefundRequested` |
| Refund succeeds | `refunded` | `refunded` | release stock, `completed -= 1`, outbox `OrderRefunded` |
| Refund fails (final) | `confirmed` | `paid` | refund record `failed`; customer may request again |

### 4.3 Concurrency guarantees
Every transition takes a row lock on the order and re-checks state with the database clock
before writing:

- **Payment** happens in three steps, so a slow provider never holds locks and a customer is
  never charged twice:
  1. *Claim:* a short transaction locks the order (`SELECT … FOR UPDATE`), checks
     `paymentStatus` with the state machine and `clock_timestamp() < expires_at`, refuses with
     `409 PAYMENT_IN_PROGRESS` if another attempt holds an unexpired claim, and stores
     `payment_claim_id` / `payment_claim_expires_at` (30 s, `PAYMENT_CLAIM_TTL_SECONDS`).
  2. *Charge:* the (simulated) provider is called outside any transaction, with the claim id as
     its idempotency key. If the call throws, the claim is released at once.
  3. *Complete:* the order is locked again and the result is written only if
     `payment_claim_id` is still this attempt's: the new status, the attempt, coupon redemption,
     the customer counter and the outbox event, and the claim is cleared. The window is not
     re-checked, because the attempt started inside it.

  The claim is a lease: if the process dies mid-payment it lapses and the order can be paid or
  expired again.
- **Expiry sweeper:** claims due rows with
  `SELECT … WHERE payment_status IN ('pending','failed') AND expires_at <= now() FOR UPDATE SKIP LOCKED`
  (skipping orders with an unexpired payment claim) and transitions them in the same statement. Products are then locked in byte order of their id (`COLLATE "C"`, the same
  order that order creation uses), so the two can never deadlock.

- **Pay vs. expire at the 10-minute boundary:** both sides lock the same row and re-check
  `expires_at` against the database clock, so exactly one wins. The payment reads the clock
  *after* taking the lock, with `clock_timestamp()` (`now()` is frozen at the start of the
  transaction), so a payment that waited for the lock past the deadline is refused. A payment started after
  `expires_at` is rejected with `409 ORDER_EXPIRED` even if the sweeper has not run yet:
  correctness does not depend on the job's timing. A payment started before it holds a claim,
  and the sweeper leaves claimed orders alone, so a charge confirmed a moment after the deadline is
  recorded rather than taken from the customer and then refused.
- **Double click on "Pay"** (or two tabs): the second request waits for the lock, then finds the
  first attempt's claim → `409 PAYMENT_IN_PROGRESS`, or the new status → `409 INVALID_STATE`. Either
  way it never reaches the provider. `POST /orders` and payments also accept an `Idempotency-Key`
  header so a client retry returns the original result instead of an error.
- **Double click on "Refund":** the second request waits for the lock, sees `refund_pending`
  and returns `200` with the current state; only the first one writes the `RefundRequested`
  event (tested with 10 concurrent requests).
- **A successful charge that loses its claim** (the provider took longer than the claim, and the
  order expired or was claimed again meanwhile) is not applied. In production this must trigger an
  automatic refund (see §9.6).
- **One refund per order:** `refunds.order_id` is UNIQUE. A refund that finally failed is
  re-requested by resetting the same row to `pending`, guarded by a conditional update.

---

## 5. Background processes

| Process | Trigger | Guarantee |
|---|---|---|
| **Expiry sweeper** | Repeatable job every 15 s (BullMQ job scheduler → runs once per tick across all worker instances) | Selects `payment_status IN ('pending','failed') AND expires_at <= now()` in batches with `FOR UPDATE SKIP LOCKED`, skips orders a payment attempt is holding (unexpired claim), applies the *expire* transition. Idempotent; after a restart/outage it simply catches up. |
| **Outbox relay** | Polls `outbox_events` every 1 s | Claims a batch with `FOR UPDATE SKIP LOCKED`, publishes to the queue (`jobId = event.id` → re-publishing is a no-op), marks them published in the same transaction. Broker down → batch rolls back, relay backs off (max 30 s), nothing is lost. |
| **Email worker** | `notifications` queue | The `email_notifications` row is created as `pending` in the payment transaction, so the UI shows it immediately. The worker renders from the order snapshot and sends via SMTP. Retries with exponential backoff: 8 attempts from 5 s (≈10 min in total). Every attempt updates `attempts`/`last_error`; after the last one the row is `failed` (dead letter) and the job is kept in Redis for 30 days for replay. |
| **Refund worker** | `refunds` queue | Calls the (simulated) refund provider outside any transaction, with an idempotency key per refund request, then applies *refund succeeds* under the order row lock: release stock, `completed -= 1`, outbox `OrderRefunded` → `refund_confirmation` email. Retries: 5 attempts from 2 s (≈30 s). After the last one the refund is `failed`, the order is `paid` again and the customer may request it again (same row reset, new provider key). A duplicate or concurrent job finds the order no longer `refund_pending` and does nothing. If the provider succeeded but recording the result failed, the refund is **never** marked failed (the customer could then be refunded twice); it stays pending for the reconciler. |
| **Refund reconciler** | Same maintenance tick as the sweeper | Refunds still `pending` 10 minutes after the request (`REFUND_STALE_AFTER_MS`; job lost, or database down while recording) get a new `RefundRequested` outbox event, at most once per interval. The worker calls the provider again with the same idempotency key, so an already-made refund is only recorded. |

Why a periodic sweeper rather than one delayed job per order: it needs no per-order state in
Redis, survives Redis data loss and restarts without special handling, and the business rule
(no payment after 10 minutes) is already enforced by `expires_at` at payment time. The only cost
is that the *displayed* status may lag by up to one sweep interval (≤15 s).

Why an outbox: the payment status change and the "send confirmation email" intent are written in
**one database transaction**. If Redis or the mail server is down, the payment still completes
and the email is sent later; nothing is lost and email never delays the payment response.
Delivery is **at-least-once**; `email_notifications (order_id, type)` is unique and checked before
sending to suppress duplicates in the normal case.

Simulated providers are controlled by env vars (`EMAIL_FAILURE_RATE`, `REFUND_FAILURE_RATE`) so
retries can be demonstrated locally. The simulated refund provider treats every error as
retryable; a real adapter would distinguish permanent declines (fail at once) from timeouts and
5xx (retry), and would usually learn the final result from a webhook.

---

## 6. Data schema (PostgreSQL)

Existing structures are normalised: `discountCoupons[]` becomes a table, `priceList` becomes two
nullable columns. Added fields are marked *(new)*.

```mermaid
erDiagram
    customers ||--o{ discount_coupons : owns
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "referenced by"
    orders ||--o{ payment_attempts : has
    orders ||--o{ refunds : has
    orders ||--o{ email_notifications : triggers
    orders ||--o{ order_events : "audit log"
    discount_coupons |o--o| orders : "reserved / redeemed by"
```

### 6.1 Existing entities

**customers**
| Column | Type | Notes |
|---|---|---|
| id | text PK | from seed |
| name | text | |
| email | text UNIQUE | stored lower-cased (CHECK); lookup uses `lower(trim(input))` |
| delivery_country | enum `GB`,`IE` | |
| order_currency | enum `GBP`,`EUR` | |
| completed_orders_count | int ≥ 0 | |
| abandoned_orders_count | int ≥ 0 | |

**discount_coupons**
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | *(new)* |
| customer_id | text FK | |
| code | text | UNIQUE (customer_id, code); matched case-insensitively |
| expired | boolean | |
| discount_percentage | numeric(5,2) | CHECK 0 < x ≤ 100 |
| category | enum null | `furniture`, `electronics` |
| reserved_by_order_id | uuid null UNIQUE | *(new)* set while an unpaid order holds it |
| redeemed_by_order_id | uuid null UNIQUE | *(new)* set on payment |
| redeemed_at | timestamptz null | *(new)* |

**products**
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| name, short_description | text | |
| in_stock | int | may be negative only for backorderable products [A6] |
| allow_selling_when_out_of_stock | boolean | |
| category | enum null | |
| price_gbp_minor | int null | CHECK ≥ 0 |
| price_eur_minor | int null | CHECK ≥ 0 |

### 6.2 New entities

**orders**
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | used in URLs |
| order_number | bigint identity UNIQUE | human-readable `#1042` |
| customer_id | text FK | |
| customer_email, customer_name | text | snapshot |
| delivery_country, currency | enum | snapshot |
| order_status | enum | §4 |
| payment_status | enum | §4 |
| vat_rate_bp | int | snapshot |
| coupon_id | uuid FK null | |
| coupon_code, coupon_percentage_bp, coupon_category | null | snapshot |
| subtotal_minor, discount_minor, net_minor, vat_minor, total_minor | int | CHECK `net = subtotal − discount`, `total = net + vat` |
| expires_at | timestamptz | created_at + 10 min |
| paid_at, expired_at, refunded_at | timestamptz null | |
| idempotency_key | text null UNIQUE | creation retries |
| payment_claim_id, payment_claim_expires_at | uuid / timestamptz null | the payment attempt currently with the provider (§4.3); both set or both null (CHECK) |
| version | int | incremented on every transition |
| created_at, updated_at | timestamptz | |

Indexes: `(customer_id, created_at DESC)` and `(created_at DESC)` for the list;
`(payment_status, expires_at)` for the sweeper.

**order_items** — `id`, `order_id` FK, `product_id` FK, `product_name`, `product_category`,
`unit_price_minor`, `quantity` (1..99), `line_subtotal_minor`, `line_discount_minor`,
`line_net_minor`, `line_vat_minor`, `line_total_minor`; UNIQUE `(order_id, product_id)`.

**payment_attempts** — `id`, `order_id`, `outcome` (`succeeded`/`failed`), `failure_reason`,
`amount_minor`, `currency`, `provider_reference`, `idempotency_key` UNIQUE null, `created_at`.
Keeps every attempt for audit even though only the last one affects status.

**refunds** — `id`, `order_id`, `amount_minor` (= order total, full refunds only), `status`
(`pending`/`succeeded`/`failed`), `attempts`, `last_error`, `provider_reference`,
`requested_at`, `completed_at`. UNIQUE `(order_id)`.

**outbox_events** — `id` uuid, `type` (`OrderPaid`, `RefundRequested`, `OrderRefunded`),
`aggregate_id`, `payload` jsonb, `created_at`, `published_at` null. Index on
`(published_at, created_at)`.

> Partial and expression indexes were avoided on purpose: Prisma 7 supports them only as a
> preview feature and would otherwise try to drop hand-written ones in later migrations.
> Invariants Prisma cannot model are hand-written **CHECK constraints** (migration
> `*_check_constraints`), e.g. the allowed order/payment status combinations and
> `total = net + vat`.

**email_notifications** — `id`, `order_id`, `type` (`order_confirmation`, `refund_confirmation`),
`recipient`, `status` (`pending`/`sent`/`failed`), `attempts`, `last_error`, `sent_at`;
UNIQUE `(order_id, type)`. Makes email state visible in the UI and API.

**order_events** — append-only audit: `order_id`, `type`, `from_status`, `to_status`,
`metadata` jsonb, `created_at`. Shown as a timeline on the order page.

---

## 7. API outline

| Method & path | Purpose |
|---|---|
| `GET /customers/lookup?email=` | Storefront profile: currency, delivery country, VAT rate, own coupons with availability (no auth in scope; would be `GET /me` behind a session) |
| `GET /products?currency=GBP` | Catalogue with price in the chosen currency and availability |
| `POST /orders/quote` | Validate cart + email + coupon and return the full calculation. No side effects. |
| `POST /orders` | Create order (header `Idempotency-Key`) |
| `GET /orders?email=&status=&cursor=` | List orders, newest first, cursor pagination |
| `GET /orders/:id` | Detail: lines, totals, statuses, attempts, refund, email state, timeline |
| `POST /orders/:id/payments` | Simulated attempt, body `{ "outcome": "success" \| "failure" }` |
| `POST /orders/:id/refund` | Request a full refund; `202` + `refund_pending`, processed by the worker |
| `GET /health` | Liveness: database reachable (`503` otherwise). Redis/worker checks are listed under production readiness in the README |

Errors use one shape: `{ "error": { "code": "COUPON_EXPIRED", "message": "...", "details": {...} } }`.

| Code | HTTP |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `CUSTOMER_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `ORDER_NOT_FOUND` | 404 |
| `PRODUCT_NOT_AVAILABLE_IN_CURRENCY`, `COUPON_NOT_FOUND`, `COUPON_EXPIRED`, `COUPON_ALREADY_USED`, `COUPON_INVALID`, `COUPON_NOT_APPLICABLE`, `IDEMPOTENCY_KEY_REUSED` | 422 |
| `INSUFFICIENT_STOCK`, `INVALID_STATE`, `ORDER_EXPIRED`, `PAYMENT_IN_PROGRESS` | 409 |

A declined payment is a business result, not an HTTP error: `POST /orders/:id/payments` returns
201 with payment status `failed`, and the attempt is recorded.

`POST /orders` returns 201 for a new order and 200 when an `Idempotency-Key` replay returns the
existing one. A key reused by a different customer is rejected.

`POST /orders/:id/refund` takes no body and no `Idempotency-Key`: an order has at most one full
refund, so the request is idempotent by nature. It returns `202 Accepted` when it starts a refund,
`200` with the current state when a refund is already pending or completed, and
`409 INVALID_STATE` for an order that is not paid (pending, failed payment, expired).

---

## 8. Code structure

Business rules live in **pure functions** with no I/O, so they are unit-tested exhaustively:

- `pricing.calculateOrder(items, coupon, vatRate) → lines + totals`
- `coupons.checkEligibility(coupon, customer, items) → ok | reason`
- `orderStateMachine.transition(state, event) → newState | InvalidTransition`

Services (`OrdersService`, `PaymentsService`, `RefundsService`) orchestrate transactions and call
those functions; workers reuse the same services. Integration tests then cover the
database-dependent guarantees: concurrent last-unit orders, pay-vs-expire race, outbox survives
a failed email, refund idempotency.

**Test setup.** Integration tests boot the real Nest app against a dedicated `fena_orders_test`
database on the docker-compose Postgres (created and migrated by Vitest's global setup; every
test truncates and re-seeds). This was chosen over Testcontainers for speed and fewer moving parts
on a local Windows/Docker Desktop setup; in CI the same tests run against a service container.
The race tests were validated by mutation: removing the stock guard from the SQL makes the
"last unit" test fail (5 of 5 orders succeeded).

---

## 9. Product decisions (confirmed)

These were raised as open questions and confirmed by the Product Manager:

1. Coupons are single-use; a refund does **not** reinstate the coupon.
2. `abandonedOrdersCount` is a counter only; it does not restrict ordering. A cap on simultaneous
   unpaid orders is a candidate future rule against stock hoarding.
3. A completed refund decrements `completedOrdersCount`.
4. Customers cannot cancel an unpaid order; it expires after the payment window.
5. An order with a 100% coupon still goes through the (simulated) payment step.
6. A real payment confirmed after its claim lapsed (provider slower than 30 s) and the order
   expired would need an automatic refund. This is out of scope for the simulation and noted for
   production.

## 10. Initial data

No seed data was supplied with the brief. **[A16]** A seed is generated that follows the given
structures and deliberately covers the edge cases: products priced in only one currency,
zero stock with and without `allowSellingWhenOutOfStock`, uncategorised products, and customers
with GB/IE × GBP/EUR combinations holding active, expired and category-specific coupons.
