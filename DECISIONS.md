# Decisions, trade-offs and limitations

## What I prioritised

I read the assignment as an operations tool where a wrong refund or a silently lost webhook costs more than a plain
screen. So I spent most of the time on the backend: the business rules, authorization, idempotency, failure handling
and tests. I built the UI last and kept it functional rather than polished. Everything required is done, plus the
optional assistant.

## Architecture

- **One Next.js app.** The REST route handlers under `/api` are thin: authenticate, validate with zod, call a service
  function. All business logic lives in `src/lib/services/*`. The server-rendered pages and the assistant call the
  same service functions, so there is one place where each rule lives and it can't be bypassed by going through a
  different entry point.
- **Postgres through Prisma.** I used Postgres both locally and in production (Neon), because I wanted real
  transactions, row-level atomic updates and advisory locks. SQLite would have meant two code paths, and its
  concurrency is weaker for the "approved twice" class of bugs.
- **A local projection of upstream data.** Orders, customers, payments, shipments, refunds and tickets are imported
  into our own tables. The UI and dashboard read only from the DB, never live from the services. That is what keeps
  the app usable when a service is down: you see the last good data and a banner telling you how old it is.
- **One integration client** (`src/lib/integrations/client.ts`) handles every call to the services: per-attempt
  timeout, retries, writing to `integration_errors` and updating `service_health`. The typed clients on top of it
  validate every response with zod, so if the vendor changes a payload shape we get an integration error instead of
  bad data in the DB.

## Data consistency

The hard part is that state changes arrive from three directions: periodic sync snapshots, webhooks, and our own
actions (cancel, refund). The mock makes this concrete. The webhook examples "do not mutate the mock service", so
after `evt-003` our DB says NC-1004 is cancelled while the Commerce API still says processing.

My rule:

- Each order, payment and shipment stores where its current status came from (`statusSource`: sync, webhook or app)
  and when the last applied event happened (`lastEventAt`).
- A **sync overwrites a status that came from a sync.** It overwrites a status set by a webhook or by our app only
  if the upstream record carries a **newer timestamp**. Only shipments have `updated_at`, so for orders and payments
  sync never overwrites a webhook or app change.
- When sync keeps the local value it stores the upstream value in `upstreamStatus`. The UI shows a **drift**
  warning and the sync run counts it. Nothing is hidden.
- When the two agree again, the source resets to `sync`.
- **Stale webhooks:** an event older than the last event already applied to that entity, or older than the
  shipment's upstream `updated_at`, is stored as IGNORED rather than applied.
- **Sync is idempotent.** Each source is diffed in memory and only changed rows are written; a second sync does
  zero writes (there's a test for this). Each source is fetched separately, so one service being down gives a
  PARTIAL run while the other sources still update.
- **Workflows fire on** webhooks, on our own cancellations, and on status changes detected by sync or refresh. They
  don't fire on the first import, which would otherwise create a burst of tickets for historical data.

## Why refunds go through approvals

Refunds move money and can't be undone. The assistant's example "request a refund for order NC-1005" is exactly the
kind of request that should not execute just because someone typed it. So every refund request, whether from the UI,
the API, a workflow action or the assistant, only creates a PENDING approval. The Payment API is called in exactly one
place, `executeRefund`, which only runs after a manager approves. Details:

- **The rules are checked twice:** when the refund is requested (captured payment; order cancelled or delivered;
  amount within the refundable balance) and again just before execution, because state may have changed in between.
  The upstream may still reject it (for example NC-1004 after `evt-003`); that is recorded as a FAILED execution.
- **The refundable balance** = captured − refunds that succeeded or might have − requests still pending. Counting
  pending requests stops two separate requests from adding up to more than the captured amount. Requests for the
  same order are serialized with a Postgres advisory lock, so two requests at the same moment can't both pass.
- **Double approval** is prevented with an atomic `UPDATE … WHERE status = 'PENDING'`. If no row changes, the
  response is 409. There's a test that fires two approvals concurrently and checks the Payment API was called once.
- **Four-eyes:** a manager can't approve their own request. I chose this because the manager role can both initiate
  and approve; without the rule, one person could move money alone. Requests created by workflows have no human
  requester, so any manager can approve them.
- **Refund responses:** NC-1010 returns HTTP 201 with `status: "failed"`. I check the status field, not the HTTP
  code, and record it as a failed execution.

## Retries and idempotency

- **GET requests** retry twice with exponential backoff and jitter on network errors, timeouts and 5xx.
- **POST requests (cancel, refund, ticket) are never retried automatically.** The mock has no idempotency keys, so
  retrying a refund whose response was lost could refund twice.
- **If a refund call times out** I don't know whether it happened. I record the refund and the approval as
  **UNKNOWN**. The next sync reads `GET /payments/refunds` and matches it by order and amount, marking it succeeded
  or failed. A failed execution (a clear error, or the service down) can be retried by a manager with an explicit
  button. UNKNOWN can't be retried, on purpose.
- **Webhook idempotency:** `event_id` is the primary key of `webhook_events` and is inserted *before* processing, so
  duplicates arriving at the same time are processed once (there's a test). An event that FAILED, for example
  because its order wasn't imported yet, can be re-delivered and will be processed again. Events that were PROCESSED
  or IGNORED are never reprocessed.
- **Ticket workflows** don't open a second ticket for the same workflow and order while one is still open, so a
  flapping shipment status doesn't spam support.

## Failure visibility

- **`integration_errors`:** every failed external call, with operation, status code, attempt count and order.
- **`service_health`:** UP, DEGRADED or DOWN per service. A 5xx on a single-record lookup (NC-1012's shipment) marks
  the service DEGRADED, not DOWN, because the carrier as a whole is fine.
- **`sync_runs`:** per-source counts (fetched, created, updated, unchanged, skipped, drift) and which sources failed.
- **`workflow_runs`:** one row per evaluation, SUCCEEDED / SKIPPED / FAILED, with the input snapshot, how each
  condition evaluated, and the error.
- **`audit_logs`:** who did what and how it turned out (SUCCESS / FAILURE / DENIED). Denied permission attempts are
  logged too.

## Auth and permissions

- Local email/password login with bcrypt. Sessions are stored in the DB; the cookie holds a random token and the DB
  holds only its SHA-256 hash, so a DB leak doesn't hand out live sessions.
- One permission matrix (`PERMS` in `src/lib/auth.ts`). `requireRole()` runs at the top of every handler, and the
  service functions check again, so the assistant and workflows can't skip the check. The UI hides buttons only for
  convenience.
- Mutating requests from a browser must be same-origin (a CSRF guard on top of SameSite=Lax).

## Mocks in production

The Python mock keeps state in memory, which doesn't work on Vercel's serverless functions: each instance would have
its own state, and it would reset at random. I ported it to TypeScript with the same routes, rules and quirks, and
store its state in Postgres (`MockRecord`). It's exposed at `/api/mock/*` with the same contract. In prod and in tests
the app calls it in-process through the same client, rather than having a function call its own URL over HTTP. Locally,
`INTEGRATION_BASE_URL` points the app at the real Python mock. I tested against both. For demos, managers can
simulate an outage of each service.

## Assumptions

- Amounts stay in integer paise everywhere; they're only formatted as rupees in the UI.
- A **delayed shipment counts as shipped** for cancellation, because that's how the Commerce API behaves.
- Cancelling an already-cancelled order returns 409 from us, even though the mock would accept it.
- Cancellation doesn't need approval (the brief only requires it for refunds). It executes immediately and is audited.
- `payment.failed` and `order.cancelled` webhooks set the status from `data.status`, as documented.
- Workflow conditions are combined with AND. Refund workflows with no amount configured request the full refundable balance.
- Operators and managers can manage workflows and run syncs; viewers can't change anything.
- The webhook endpoint is system-to-system and has no user session.

## Known limitations and what I would do next

- **Webhook authentication.** There is only an optional shared-secret header, left off in the demo so reviewers can
  use the test panel and curl. Real webhooks need HMAC signatures with timestamps.
- **No rate limiting** on login. No password reset or user management; the demo accounts are seeded.
- **Sync runs on demand** (button or API) and on deploy, not on a schedule. Next I'd add a Vercel cron, and
  incremental sync if the upstream supported `updated_since`.
- **No queue.** Workflow actions run synchronously inside the request that triggered them. If the process crashes
  midway, an event can be PROCESSED without all its runs recorded. With more time I'd use an outbox table and a
  worker with retries for workflow actions.
- **UNKNOWN refunds are matched by order and amount.** That's ambiguous if two identical refunds are in flight for one
  order. Real payment APIs offer idempotency keys, which would make this exact.
- **The concurrent-sync guard** is a soft check on a RUNNING row, not a lock. That's acceptable because sync is
  idempotent anyway.
- **The UI is plain.** No charts library, no real-time updates (pages refresh after each action).
- **The assistant is rule-based** (regex intents). It handles the documented examples and a few variants; it's not
  general natural-language understanding.
