# Fena Orders

An e-commerce **Orders module**: checkout with coupons and GB/IE VAT, simulated payments, automatic
expiry of unpaid orders after 10 minutes, asynchronous confirmation emails that are never lost,
full refunds, and a React storefront to drive it all.

| | |
|---|---|
| **Backend** | Node.js · TypeScript 6 · NestJS 12 · Prisma 7 · PostgreSQL 17 |
| **Background work** | Separate worker process · Redis 7 + BullMQ · transactional outbox |
| **Email** | nodemailer → Mailpit (local SMTP sink with a web UI) |
| **Frontend** | React 19 · Vite 8 · TanStack Query · React Router |
| **Tests** | Vitest · Supertest · Testing Library: 179 API tests, 33 web tests |

The detailed domain and data design (business rules, status model, schema, API, error codes) is in
**[docs/01-domain-design.md](docs/01-domain-design.md)**. This README covers how to run the project
and why it is built the way it is.

**Contents:** [Quick start](#quick-start) · [What is implemented](#what-is-implemented) ·
[Architecture](#architecture) · [Decisions and trade-offs](#decisions-and-trade-offs) ·
[Assumptions and limitations](#assumptions-and-limitations) · [Testing](#testing) ·
[Production readiness](#production-readiness) · [Working with AI](#working-with-ai)

---

## Quick start

**Prerequisites:** Node.js ≥ 22.12, pnpm 12 (`npm i -g pnpm` or `corepack enable`), Docker with Compose.

```bash
pnpm install
pnpm infra:up                         # Postgres, Redis, Mailpit (waits until healthy)
cp .env.example apps/api/.env         # defaults work as-is with docker compose
pnpm --filter @fena/api db:deploy     # apply migrations
pnpm db:seed                          # products, customers and coupons

# three terminals
pnpm dev:api                          # http://localhost:3000
pnpm dev:worker                       # expiry sweeper, outbox relay, email + refund workers
pnpm dev:web                          # http://localhost:5173
```

| URL | What |
|---|---|
| http://localhost:5173 | Storefront |
| http://localhost:8025 | Mailpit: every email the system sends |
| http://localhost:3000/health | API health (database check) |
| [apps/api/requests.http](apps/api/requests.http) | Ready-made API requests (VS Code REST Client / JetBrains HTTP client) |

`pnpm db:reset` drops the database, migrates and re-seeds. `pnpm infra:down` stops the containers.

### Things to try

Anyone can browse the catalogue and fill a cart. The email is asked for only at checkout.
There is no login, so the email is the customer identity, as in the brief. Seeded customers:

| Email | Delivery · currency | Coupons |
|---|---|---|
| `alice@example.com` | GB · GBP | `WELCOME10` (10%), `FURNITURE20` (20% furniture), `SPRING15` (expired) |
| `brian@example.com` | IE · EUR | `TECH15` (15% electronics), `SAVE12_5` (12.5%), `SUMMER5` (expired) |
| `ciara@example.com` | IE · GBP | `FREEBIE100` (100%) |
| `david@example.com` | GB · EUR | none |
| `emma@example.com` | GB · GBP | `DESK25` (25% furniture) |

- **Checkout:** add items, pick a coupon from the hints under the coupon field, and watch the
  server-calculated VAT and discount. Try an expired coupon, or a category coupon on a cart with no
  product of that category.
- **Payment:** on the order page, *Pay* succeeds and *Simulate a declined card* fails. A failed
  payment can be retried until the 10-minute window closes. The confirmation email appears in Mailpit.
- **Expiry:** leave an order unpaid. To avoid waiting 10 minutes, set `ORDER_PAYMENT_TTL_SECONDS=60`
  in `apps/api/.env` and restart the API. The worker cancels the order, releases stock and the
  coupon, and increments the customer's abandoned-orders counter, all without any client involvement. *Order these items again* on the expired order puts the same items and coupon back in the cart, so the customer only needs to check the new total and place the order.
- **Refund:** refund a paid order. The worker processes it and a refund email follows.
- **Failures:** set `EMAIL_FAILURE_RATE=0.5` or `REFUND_FAILURE_RATE=0.5` and restart the worker.
  The order page shows attempts and errors while the retries happen. With `REFUND_FAILURE_RATE=1`
  the refund ends up `failed`, the order is `paid` again and can be refunded again.
- **Stock:** the *27" 4K Monitor* has 2 units and the *LED Desk Lamp* has 1. The *Walnut Bookshelf*
  has 0 but can be backordered. The *Three-Seat Sofa* is out of stock.

---

## What is implemented

| Requirement | Where |
|---|---|
| Create an order by customer email, with a single-use coupon (optionally limited to a category) and VAT by delivery country (GB 20%, IE 23%) | `POST /orders`, `POST /orders/quote` · [pricing](apps/api/src/orders/domain/pricing.ts), [coupon rules](apps/api/src/orders/domain/coupon-eligibility.ts) |
| Stock reserved at creation, never oversold under concurrency | [orders.service.ts](apps/api/src/orders/orders.service.ts) |
| Simulated payment (success or failure), retries within the window, order and payment statuses | `POST /orders/:id/payments` · [state machine](apps/api/src/orders/domain/order-state-machine.ts) |
| Unpaid orders expire after 10 minutes, whatever the client does, releasing stock and coupon | worker: [order-expiry.service.ts](apps/api/src/orders/order-expiry.service.ts) |
| Confirmation email: asynchronous, retried, never lost, never blocks payment | outbox → BullMQ → [email processor](apps/api/src/notifications/email-notification.processor.ts) |
| Full refunds: asynchronous, retried, idempotent | `POST /orders/:id/refund` · [refund processor](apps/api/src/refunds/refund.processor.ts) |
| Order management: list (filters, cursor pagination), detail with lines, payments, refund, emails and an audit timeline | `GET /orders`, `GET /orders/:id` |
| Customer counters (`completedOrdersCount`, `abandonedOrdersCount`) | updated in the same transaction as the status change |
| Storefront: catalogue (guest browsing), cart, checkout, payment, refund, order history, one-click re-order of an expired order | [apps/web](apps/web/src) |

---

## Architecture

```mermaid
flowchart LR
    browser["Browser<br/>React SPA"] -- "/api/*" --> api["API process<br/>NestJS"]
    api -- "transactions,<br/>row locks" --> db[("PostgreSQL<br/>orders, outbox_events, …")]
    api -- "charge" --> pay["Payment gateway<br/>(simulated)"]

    subgraph worker["Worker process"]
        relay["Outbox relay"]
        expiry["Expiry sweeper"]
        email["Email consumer"]
        refund["Refund consumer"]
    end

    relay -- "poll unpublished events" --> db
    relay -- "enqueue, jobId = event id" --> redis[("Redis<br/>BullMQ queues")]
    redis -- "notifications" --> email
    redis -- "refunds" --> refund
    redis -- "scheduler, every 15 s" --> expiry
    email -- "SMTP" --> mail["Mailpit"]
    refund -- "refund" --> rp["Refund provider<br/>(simulated)"]
    expiry & email & refund -- "state changes" --> db
```

**Two processes from one codebase.** The API handles HTTP. The worker (`src/worker.ts`) has no
HTTP server and runs scheduled and queued jobs. They scale separately and share the domain services.

**PostgreSQL is the source of truth; Redis is only transport.** Every state change, and every
intent to do something later ("send the confirmation email", "refund this order"), is written in
**one database transaction**: the row in `outbox_events` commits together with the status change.
The relay then moves events into BullMQ. If Redis or SMTP is down, payments still succeed and the
work is done once they come back. If Redis loses its data, the outbox and the sweeper still have
everything they need.

### Main flows

1. **Create order:** validate the cart, look up the customer by email, check the coupon, price
   the order in integers, then in one transaction reserve stock (one conditional `UPDATE` per
   product, in id order), reserve the coupon, and insert the order with `expires_at = now + 10 min`.
   An `Idempotency-Key` makes a retried request return the original order.
2. **Pay:** in a short transaction, lock the order row (`SELECT … FOR UPDATE`), check its state and
   `expires_at` against the database clock, and **claim** it for this attempt (an attempt id with a
   30 s expiry). A second attempt at the same time gets `409 PAYMENT_IN_PROGRESS` and never reaches the
   provider. Then call the (simulated) gateway **outside** any transaction, with the attempt id as its
   idempotency key. Finally, lock the row again and, if the claim is still this attempt's, write the
   result: the attempt, the statuses, coupon redemption, the counter, a pending email notification
   and an `OrderPaid` outbox event.
3. **Expire:** every 15 s the sweeper claims due orders with `FOR UPDATE SKIP LOCKED`, cancels them
   and releases stock and coupons. A payment checks the window itself when it starts, so a late
   payment is refused even if the sweeper has not run yet. The sweeper skips an order while a payment
   attempt holds it, so a payment started in time is recorded even if the provider answers just after
   the deadline (instead of the customer being charged for a cancelled order).
4. **Email:** `OrderPaid` → `notifications` queue → render from the order snapshot → SMTP.
   8 attempts with exponential backoff (≈10 min). After that the notification is `failed` and the
   job is kept for replay. Delivery is at-least-once, with duplicate suppression.
5. **Refund:** `POST /orders/:id/refund` moves the order to `refund_pending` and writes
   `RefundRequested` (202). The worker calls the provider with an idempotency key, then completes
   under the row lock: release stock, decrement the counter, `OrderRefunded` → refund email.
   5 attempts (≈30 s). After the last failure the order is `paid` again and the refund can be retried.
   If the provider refunded but the result could not be recorded, the refund is never marked
   failed (that would allow a second refund). The maintenance sweep re-queues refunds stuck in
   `refund_pending` for more than 10 minutes, and the same provider key makes this safe.

Status model and transition table: [docs/01 §4](docs/01-domain-design.md#4-status-model).
Background jobs: [§5](docs/01-domain-design.md#5-background-processes).

### Project layout

```
apps/
  api/
    prisma/            schema, migrations (incl. hand-written CHECK constraints), seed
    src/
      orders/domain/   pure business rules: money, pricing, coupon eligibility, state machine
      orders/          create, quote, list, detail, expiry; row locking and stock helpers
      payments/        payment endpoint and simulated gateway
      refunds/         refund endpoint, worker-side processor, simulated provider
      notifications/   email processor, templates, SMTP mailer
      outbox/          outbox relay and the publisher interface
      worker/          worker process: BullMQ queues, consumers, expiry scheduler
      customers/ catalog/ health/ common/
    test/              integration tests against a real Postgres (+ Redis, Mailpit)
    requests.http      manual API walkthrough
  web/
    src/api/           typed fetch client and DTO types
    src/pages/         Shop, Orders, Order detail
    src/components/    cart, sign-in, shared UI
    src/state/         session: email and carts in localStorage
docs/01-domain-design.md
docker-compose.yml     Postgres, Redis (AOF), Mailpit
```

---

## Decisions and trade-offs

The reasoning for each rule is in [docs/01](docs/01-domain-design.md). These are the ones that
shape the system most:

- **Money is integers.** Amounts are stored in minor units, and percentages and VAT rates in basis
  points (12.5% = 1250 bp). Rounding is half-up per line, and order totals are sums of lines, so
  the lines on the order page and in the email always add up to the total. VAT is charged on the
  amount after discount. All of it lives in pure functions with exhaustive unit tests.
- **Stock is reserved at order creation, not at payment.** This is what the 10-minute window is
  for. Reserving at payment would let two customers pay for the last unit. Reservation is a single
  conditional `UPDATE … WHERE in_stock >= qty`, so it is atomic without application-level locks.
- **Two statuses, one state machine.** *Order status* tracks the business lifecycle and *payment
  status* tracks the money. Both change together through one transition function. A database CHECK
  constraint allows only valid combinations.
- **A periodic sweeper instead of a delayed job per order.** It keeps no per-order state in Redis,
  recovers from outages by simply catching up, and correctness does not depend on its timing, because
  payment checks `expires_at` itself. The cost is that the *displayed* status can lag by up to 15 s.
- **A transactional outbox instead of enqueuing from the request.** Enqueuing directly after a
  commit loses the job if the process dies in between, and enqueuing before the commit sends emails
  for payments that rolled back.
- **Slow external calls happen outside transactions.** Payment and refund providers are called
  without holding a row lock, and the result is applied afterwards under the lock, with a re-check.
  For payments, a short-lived **claim** written under the lock before the call makes sure only one
  attempt per order is with the provider at a time. It is a lease rather than a lock, so a crashed
  process cannot block an order for longer than 30 s.
- **Idempotency:** `Idempotency-Key` for order creation and payments, because both create something.
  Refunds are idempotent by state instead: an order has at most one full refund, so a repeated
  request returns `200` with the current state.
- **Declined payment is a result, not an error:** `201` with payment status `failed`. HTTP errors
  are reserved for requests that cannot be processed (`409 ORDER_EXPIRED`, `409 INVALID_STATE`, …).
- **Snapshots:** an order copies customer, prices, VAT rate and coupon, so later catalogue or rate
  changes never alter past orders or re-sent emails.
- **The frontend never calculates money.** The cart asks `POST /orders/quote` (debounced) and shows
  exactly what `POST /orders` will charge. "Place order" is enabled only when the totals on screen
  belong to the cart on screen. The payment countdown uses server time (from the `Date` header), so
  a wrong client clock cannot show "Pay" for an expired order.
- **Integration tests use a real Postgres** (a separate `fena_orders_test` database on the compose
  instance) instead of mocks or Testcontainers. The important guarantees are row locks and
  constraints, and only a real database can test those. This is faster than Testcontainers on
  Docker Desktop, and a CI service container works the same way.

---

## Assumptions and limitations

Assumptions are numbered **[A1]–[A16]** in [docs/01](docs/01-domain-design.md). The main ones:

- No initial data came with the brief, so the seed was generated to cover the edge cases: products
  priced in one currency only, zero stock with and without backorder, uncategorised products, all
  four country × currency combinations, expired and category-specific coupons.
- Any country/currency combination is valid: the currency selects the price list and the country
  selects the VAT rate. A product without a price in the customer's currency cannot be ordered.
- Coupons are single-use. They are reserved at creation, redeemed at payment and released on
  expiry. A refund does **not** give the coupon back.
- Refunds release stock (there is no fulfilment, so goods are considered never shipped) and decrement
  `completedOrdersCount`.
- A 100% coupon still goes through the payment step, to keep one flow.
- Customers cannot cancel an unpaid order; it expires.

Known limitations:

- **No authentication.** The email is the identity, as in the brief. Anyone who knows an email can
  see that customer's orders. Order detail URLs use unguessable UUIDs.
- **Providers are simulated.** If a real provider took longer than the 30 s payment claim and the
  order expired meanwhile, a successful charge is not applied and would need an automatic refund
  ([docs/01 §9](docs/01-domain-design.md#9-product-decisions-confirmed)). When the provider gives no
  answer at all, the claim is released at once; a real adapter would first ask the provider whether
  the charge went through. The simulated refund provider treats every error as retryable.
- **An `Idempotency-Key` is not bound to the request body.** Reusing a key with a different cart
  (or a different payment outcome) returns the original result instead of
  `422 IDEMPOTENCY_KEY_REUSED`. A hash of the request should be stored next to the key.
- Full refunds only. There is no admin or back-office UI.
- API DTO types are duplicated by hand in `apps/web/src/api/types.ts`. A real project would generate
  them from an OpenAPI spec or share a package.
- No browser end-to-end tests. Frontend tests render real components against a mocked `fetch`.

---

## Testing

```bash
pnpm test           # everything (API needs `pnpm infra:up`; the test database is created automatically)
pnpm test:api       # 13 files, 179 tests: unit + integration
pnpm test:web       # 4 files, 33 tests: components and pages in jsdom
pnpm typecheck
pnpm --filter @fena/api test:unit    # pure domain tests only, no infrastructure, < 1 s
```

| Layer | What it covers |
|---|---|
| **Unit** (`apps/api/src/**/*.spec.ts`, 93 tests) | Money rounding, pricing (discount per category, VAT after discount, worked examples), coupon eligibility, every allowed and forbidden state transition, email templates |
| **Integration** (`apps/api/test/*.int.test.ts`) | The real Nest app over HTTP against Postgres: order creation and every rejection path (rejected orders leave no trace), idempotency including concurrent identical keys, **the last unit sold exactly once** under a race, a single-use coupon applied to only one of several concurrent orders, payment vs. expiry at the 10-minute boundary (including a payment that waited for the row lock past the deadline), double-click on "Pay" and two simultaneous attempts reaching the provider only once, a slow provider answering after the deadline, a lapsed or lost payment claim, the same product lock order in JavaScript and SQL, expiry batches and `SKIP LOCKED`, outbox behaviour while the broker is down, email retries and dead letter, refund idempotency under 10 concurrent requests, two workers processing the same refund job, a refund whose result could not be recorded and its re-queueing, end-to-end pipelines through real BullMQ and Mailpit |
| **Web** (`apps/web/src/**/*.test.tsx`) | Totals come from the server, a rejected coupon is reported and dropped, order placement sends an `Idempotency-Key`, the countdown and pay button follow server time, refund confirmation, guest browsing and the cart surviving sign-in, re-ordering the items of an expired order (its coupon applied once only), switching coupons quickly, placing an order keeps the unavailable lines in the cart |

Every test resets the database and re-seeds it, so tests are independent. The race tests start real
concurrent requests and check the database afterwards.

**The tests were checked against deliberately broken code** (mutation testing by hand). Each of
these changes made at least one test fail before being reverted:

- removing the stock guard from the reservation SQL ("last unit": 5 of 5 concurrent orders succeeded);
- not releasing stock on refund (4 tests);
- removing the `refund_pending` re-check when completing a refund (the two-workers test);
- allowing payment after the window on the client (a web test);
- reading the database time before taking the order lock in payments (the lock-wait test: paid instead of `409 ORDER_EXPIRED`);
- each of the three payment-claim safeguards: no `PAYMENT_IN_PROGRESS` check (the provider was called twice), a sweeper that ignores the claim (an order being paid got expired), no ownership check when completing (a lost claim was applied);
- each of the three cart fixes from the code review (coupon state not cleared, a stale coupon error applied to a new coupon, the whole cart emptied after ordering).

---

## Production readiness

**Already in place**

- Correctness under concurrency: row locks, conditional updates, consistent lock order (no
  deadlocks), `SKIP LOCKED` for workers, database clock for time decisions.
- Invariants in the database itself: CHECK constraints (status combinations, `total = net + vat`,
  non-negative amounts), unique constraints (one refund per order, one email per type, idempotency
  keys, coupon reserved or redeemed by one order).
- Durable asynchronous work: transactional outbox, idempotent publishing (`jobId = event.id`),
  retries with exponential backoff, dead-lettered jobs kept for 30 days, Redis AOF persistence.
- Graceful shutdown in API and worker (in-flight jobs finish, connections close).
- One error format with stable codes, input validation with Zod, an audit timeline per order.
- Configuration through environment variables only. Health endpoint for the database.

**Needed before real traffic**

| Area | What to do |
|---|---|
| **Identity and access** | Real authentication; `GET /me` instead of email lookup; orders visible only to their owner; an admin role for refunds; rate limiting on lookup, quote and order creation |
| **Payments** | Real provider (e.g. hosted checkout + webhooks as the source of truth), signature verification, automatic refund of a charge whose claim lapsed (provider slower than 30 s), asking the provider about an attempt that got no answer, reconciliation job, PCI scope kept at the provider |
| **Refunds** | Distinguish permanent declines from transient errors, confirm by webhook, alert on `failed` and on refunds re-queued by the reconciler, partial refunds if the business needs them |
| **Email** | Transactional email provider (SES, Postmark…) with SPF/DKIM, bounce and complaint handling, templates owned by the business, replay tooling for dead-lettered jobs |
| **Observability** | Structured JSON logs with a request/order id, metrics (orders, payment outcomes, queue depth and age, outbox lag, email failures), tracing across API → outbox → worker, alerts on dead letters and outbox lag; health check extended to Redis and the readiness of the worker |
| **Data** | Managed Postgres with backups and PITR, `prisma migrate deploy` as a release step with expand/contract migrations, connection pooling (PgBouncer), retention for `outbox_events` and job history, PII handling (GDPR erasure, keeping email out of logs) |
| **Delivery** | CI running typecheck, unit and integration tests (Postgres and Redis service containers), container images for API, worker and static web, secrets in a secret manager, staging environment |
| **Scaling** | API and worker are stateless and scale horizontally; the sweeper and relay already coordinate through `SKIP LOCKED` and the BullMQ scheduler. At higher volume: partition or archive old orders, shard queues by type |
| **Frontend** | Shared or generated API types, error tracking (e.g. Sentry), end-to-end tests (Playwright) for checkout and payment, CSP and security headers at the CDN, accessibility audit, localisation and currency formatting per market |
| **Product** | Limit on simultaneous unpaid orders per customer (stock hoarding), stock reservation tuning, customer-initiated cancellation of unpaid orders |

---

## Working with AI

This project was built with **Claude Code** (Anthropic) as a pair programmer, working in stages, as
a real project would: domain and data design → order creation → payments and expiry → emails →
refunds → frontend → documentation. Each stage ended with a summary and a review before the next
one started, and every stage was committed separately (see `git log`).

**How the work was split**

- **Human:** scope and staging, the product decisions in
  [docs/01 §9](docs/01-domain-design.md#9-product-decisions-confirmed) (single-use coupons, no coupon
  on refund, counter behaviour, no cancellation, 100% coupons still paid), reviewing each stage,
  asking for clarifications that changed the design docs (for example, separating "a repeated refund
  request" from "two workers completing the same refund"), and UX direction (the colour palette,
  browsing without an email).
- **AI:** proposing the design and the open questions, writing the code, tests and documentation,
  running the test suites, typecheck and builds, and checking behaviour against the running
  services (Mailpit, the Vite proxy, real refunds through the worker).

**Practices that kept the output trustworthy**

- **Design before code.** The data model, rounding rules, status machine and concurrency strategy
  were written down and agreed before implementation, so the generated code had a spec to follow
  and to be checked against.
- **Tests as the acceptance criterion, verified by mutation.** Generated tests can pass without
  testing anything. The key guarantees were therefore checked by breaking the code on purpose and
  confirming the tests fail (see [Testing](#testing)).
- **Real infrastructure in tests.** Locks, constraints and `SKIP LOCKED` cannot be mocked
  meaningfully, so the integration tests run against Postgres, Redis and Mailpit.
- **Tests exercise production code.** A test that simulated expiry with a hand-written database
  update was replaced with a call to the real expiry service.

**Where AI output needed correcting**

- A React render loop: a new object or array literal on every render kept retriggering the debounced
  quote request. The tests exposed it, and it was fixed with memoisation and stable constants.
- A test assertion against the Mailpit API was too strict about the recipient object shape.
- Supply chain: some of the newest package versions had been published less than a day earlier and
  had been excluded from pnpm's minimum release age policy. They were rolled back to older releases
  that pass the policy, and the exclusions were removed.
- In general, everything touching money, time and concurrency was treated as untrusted until a test
  proved it, and API behaviour was checked by hand with `requests.http`.
