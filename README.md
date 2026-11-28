# NovaCommerce — Customer Operations Control Center

Internal operations platform for NovaCommerce. It integrates the Commerce, Payment and Shipping services, keeps a
persistent local projection of orders, enforces refund/cancellation rules and approvals on the backend, runs
configurable workflow automations, and records an audit trail of every consequential action.

**Stack:** Next.js 15 (App Router, route handlers) · TypeScript · PostgreSQL + Prisma · Tailwind · Vitest

- **Live demo:** https://infinex-ops-control-center.vercel.app (log in with any demo account below)
- **Repository:** https://github.com/notlevi911/infinex-ops-control-center
- Architecture, trade-offs and limitations: [DECISIONS.md](DECISIONS.md)

## Demo accounts

All passwords are `demo1234`.

| Email | Role | Can |
|---|---|---|
| `operator@nova.test` | OPERATOR | view everything, cancel orders, request refunds, run sync, manage workflows |
| `manager@nova.test` | MANAGER | everything an operator can + approve/reject refunds, toggle simulated outages |
| `viewer@nova.test` | VIEWER | read-only |

A manager cannot approve a refund they requested themselves (four-eyes rule). Refunds requested by an operator,
a workflow or the assistant can be approved by any manager.

## Quick demo path

1. Log in as **operator** → Orders → `NC-1002` (delivered, captured) → *Request refund*. It goes to the approval queue; no money moves.
2. Integrations → *Send a test webhook* → `evt-001` (NC-1001, ₹1,375): the "delayed + over ₹5,000" workflow runs and is **skipped**. Send it again: **duplicate**.
3. Send the `NC-1024` delayed event (₹10,000): the workflow **creates a support ticket** via the Commerce API.
4. Log in as **manager** → Approvals → approve the NC-1002 refund → executed via the Payment API (succeeded). Try `NC-1010`: the provider returns a failed refund, recorded as **FAILED**.
5. As manager on Integrations, *Take shipping down*, then *Sync now*: the run is **PARTIAL**, an integration error is logged, the banner appears and every page keeps serving cached data. Restore it afterwards.
6. Log in as **viewer**: there are no action buttons, and the API returns 403 if you call it directly.

## Running locally

Requirements: Node 20+, pnpm, PostgreSQL 14+ (Homebrew, Docker or any URL), Python 3.9+ for the provided mocks.

```bash
pnpm install
cp .env.example .env                 # then set DATABASE_URL
# e.g. docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16
pnpm mock                            # terminal 1: python3 attachments/mock_services.py on :8765
pnpm db:migrate                      # create schema (prisma migrate dev)
pnpm db:seed                         # demo users, example workflows, initial sync
pnpm dev                             # http://localhost:3000
```

The seed is idempotent and safe to re-run. It upserts users and workflows, and runs the initial import only when
the orders table is empty. You can always re-import with *Sync now* or `POST /api/sync`.

### Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string (pooled URL on Neon) |
| `DATABASE_URL_UNPOOLED` | prod | Direct Neon URL, used only for `migrate deploy` + seed in `vercel-build` |
| `INTEGRATION_BASE_URL` | no | Base URL of the NovaCommerce services. `http://127.0.0.1:8765` = the provided Python mocks. **Unset** = use the built-in TypeScript port of the mocks (used in prod and tests). |
| `INTEGRATION_TIMEOUT_MS` | no | Per-attempt timeout for upstream calls (default 4000) |
| `INTEGRATION_BACKOFF_MS` | no | Base retry backoff (default 200; doubles each attempt) |
| `WEBHOOK_SECRET` | no | If set, `POST /api/webhooks` requires header `x-webhook-secret` |
| `SEED_RESET_MOCK` | no | `1` = seed also resets the ported mock's state to `business_data.json` |

### Mock services

- **Python (as provided):** `pnpm mock` runs `attachments/mock_services.py` on port 8765. Point the app at it with
  `INTEGRATION_BASE_URL=http://127.0.0.1:8765`. Its state is in memory and resets when it restarts; the app's own data stays in Postgres.
- **Ported (TypeScript):** `src/lib/mock/store.ts` is a line-by-line port with the same routes, rules and quirks
  (NC-1012 shipping lookup → 503, NC-1010 refund → `failed`). Its state lives in Postgres (`MockRecord`) so it
  stays consistent across serverless instances. It is exposed over HTTP at `/api/mock/*` (e.g.
  `GET /api/mock/commerce/orders`) with the same contract as the Python service. When `INTEGRATION_BASE_URL` is
  unset, the app calls it in-process through the same client (timeouts, retries and error logging still apply).
  Managers can simulate an outage per service from the Integrations page.

### Tests

```bash
createdb nova_test            # once; or set TEST_DATABASE_URL
pnpm test
```

The tests run against a real Postgres test database (migrated automatically, truncated before every test) and the
in-process ported mock. They call the route handlers directly with real session cookies. 49 tests cover:

- cancel blocked for shipped/delivered (including a delayed shipment); refund blocked without a captured payment or with the wrong order state; amount limits, including pending requests
- refund creates a pending approval and doesn't execute until a manager approves; operator and viewer get 403 on approve; viewer can't initiate; double approval (concurrent) executes once; four-eyes rule; NC-1010 failed refund; payment outage followed by retry; upstream 409 because local state is stale
- duplicate and concurrent duplicate webhooks processed once; malformed payloads rejected; unknown order recorded and re-deliverable; stale events ignored
- workflow SUCCEEDED on match, SKIPPED on non-match (evt-001), FAILED run plus integration error when the external call fails; ticket dedupe; disabled workflows; refund action goes through approvals
- sync idempotent (second run makes zero writes); PARTIAL run when a service is down; routes keep serving data while every service is down; NC-1012 503 keeps the cached shipment; webhook-versus-sync drift rule; a refund timeout is recorded as UNKNOWN (no retry) and reconciled by the next sync
- assistant intents, rules and permissions

### Sending webhooks with curl

```bash
curl -X POST http://localhost:3000/api/webhooks -H 'content-type: application/json' \
  -d '{"event_id":"evt-001","type":"shipment.updated","occurred_at":"2026-11-22T10:00:00Z","order_id":"NC-1001","data":{"status":"delayed"}}'
```

Or use the *Send a test webhook* panel on the Integrations page, which is preloaded with `webhook_examples.json`.

## Deploying (Vercel + Neon)

1. Import the repo into Vercel. Add **Storage → Neon Postgres**; this injects `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.
2. Leave `INTEGRATION_BASE_URL` unset, so the app uses the ported mocks.
3. Deploy. `pnpm vercel-build` runs `prisma migrate deploy`, then the idempotent seed (including the initial import into an empty DB), then `next build`.
4. Turn off Deployment Protection so the URL opens without a Vercel login.
5. A `.vercelignore` keeps local `.env` files out of CLI deploys. Without it, a local `INTEGRATION_BASE_URL` would point prod at `127.0.0.1`.

## API reference

All endpoints are JSON. Authentication is a session cookie (`nova_session`, httpOnly, SameSite=Lax, 8h) obtained from
`POST /api/auth/login`. Mutating requests from a browser must be same-origin. Every handler checks the role on
the server.

**Errors** come back as `{ "error": string, "code": string, "details"?: any }`. Status codes:

| Status | Meaning |
|---|---|
| 400 | Validation failed |
| 401 | Not logged in |
| 403 | Role not allowed, cross-origin, or self-approval |
| 404 | Not found |
| 409 | Conflict: already reviewed, already cancelled, upstream rejected, or a sync is already running |
| 422 | Business rule violated |
| 503 | Upstream service unavailable |

**Roles:** *any* = VIEWER, OPERATOR or MANAGER · *initiate* = OPERATOR or MANAGER · *manager* = MANAGER.

### Auth

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| POST | `/api/auth/login` | public | `{ email, password }` | `200 { user }` + cookie · `401` |
| POST | `/api/auth/logout` | public | – | `200` |
| GET | `/api/auth/me` | any | – | `200 { user }` |

### Orders

| Method | Path | Role | Body / query | Response |
|---|---|---|---|---|
| GET | `/api/orders` | any | `?q=&status=&paymentStatus=&shipmentStatus=&page=1&pageSize=20` (q matches order id, customer name, email) | `200 { items[], total, page, pageSize, totalPages }` |
| GET | `/api/orders/:id` | any | – | `200 { order (customer, payment, shipment, refunds, approvals, tickets, runs), timeline[], audit[], webhooks[], integrationErrors[], drift[], eligibility: { cancel, refund, refundableMinor } }` · `404` |
| POST | `/api/orders/:id/cancel` | initiate | `{ reason? }` | `200 { order, workflowRuns[] }` · `409` already cancelled / Commerce API rejected · `422` shipped/delivered (or shipment shipped/delayed/delivered) · `503` Commerce down |
| POST | `/api/orders/:id/refund` | initiate | `{ reason, amountMinor? }` (integer paise; omitted = full refundable balance) | `201 { approval }` (status `PENDING`; nothing executed) · `422` payment not captured / order not cancelled or delivered / amount over refundable balance |
| POST | `/api/orders/:id/refresh` | initiate | – | `200 { orderId, refreshedAt, stale: [{ service, error }] }` (cached data kept for failed services) |

### Approvals

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| GET | `/api/approvals` | any | `?status=PENDING\|APPROVED\|REJECTED` | `200 { approvals[] }` |
| POST | `/api/approvals/:id/approve` | manager | `{ note? }` | `200 { approval }` with `executionStatus` `SUCCEEDED` / `FAILED` (+`executionError`) / `UNKNOWN` (timeout; reconciled by next sync) · `403` (non-manager, or own request) · `409` already reviewed |
| POST | `/api/approvals/:id/reject` | manager | `{ note }` (required) | `200 { approval }` · `409` already reviewed |
| POST | `/api/approvals/:id/retry` | manager | – | `200 { approval }`: re-executes an approved refund whose execution `FAILED` · `409` otherwise |

### Workflows

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| GET | `/api/workflows` | any | – | `200 { workflows[] }` |
| POST | `/api/workflows` | initiate | see below | `201 { workflow }` · `400` |
| GET | `/api/workflows/:id` | any | – | `200 { workflow (with last 50 runs) }` |
| PATCH | `/api/workflows/:id` | initiate | any subset of the fields, e.g. `{ "enabled": false }` | `200 { workflow }` (the merged result is validated) |
| GET | `/api/workflows/runs` | any | `?status=SUCCEEDED\|FAILED\|SKIPPED&workflowId=` | `200 { runs[] }` |

Workflow body:

```json
{
  "name": "Delayed high-value shipment → support ticket",
  "trigger": "SHIPMENT_UPDATED",            // PAYMENT_FAILED | SHIPMENT_UPDATED | ORDER_CANCELLED
  "conditions": [                            // at least one; all must match
    { "field": "shipment.status", "op": "eq", "value": "delayed" },
    { "field": "order.amountMinor", "op": "gt", "value": 500000 }
  ],
  "action": "CREATE_SUPPORT_TICKET",         // or REQUEST_REFUND
  "actionConfig": { "reason": "…", "amountMinor": 10000 },   // amountMinor: refunds only; omitted = full refundable
  "enabled": true
}
```

Fields: `order.amountMinor`, `order.status`, `order.channel`, `payment.status`, `payment.amountMinor`, `shipment.status`.
Operators: `eq`, `neq` (all fields); `gt`, `gte`, `lt`, `lte` (numeric fields only). Amounts are in paise.

### Integration, sync and webhooks

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| POST | `/api/sync` | initiate | – | `200 { run: { status: SUCCEEDED\|PARTIAL\|FAILED, stats per source { fetched, created, updated, unchanged, skipped, drift } } }` · `409` if a sync is already running |
| GET | `/api/sync` | any | – | `200 { runs[] }` (last 20) |
| GET | `/api/health` | any | – | `200 { transport, services: [{ service, status UP\|DEGRADED\|DOWN, lastError, lastOkAt }], lastSync }` |
| POST | `/api/health/check` | any | – | probes each service now |
| GET | `/api/integrations/errors` | any | `?service=&page=` | `200 { items[], total }` |
| POST | `/api/webhooks` | system (optional `x-webhook-secret`) | `{ event_id, type, occurred_at, order_id, data: { status } }` | `200 { status: PROCESSED, workflowRuns[] }` · `200 { status: DUPLICATE }` · `202 { status: IGNORED }` (stale or unsupported type) · `422 { status: FAILED }` (unknown order; can be re-delivered) · `400` malformed |
| GET | `/api/webhooks` | any | – | `200 { events[] }` |

Supported event types: `shipment.updated` (sets the shipment status), `payment.failed` (sets the payment status), and
`order.cancelled` (sets the order status). Each fires the matching workflow trigger.

### Other

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| GET | `/api/dashboard` | any | – | totals, status breakdowns, payment/shipment issues, pending approvals, workflow runs, recent activity, sync health |
| GET | `/api/audit` | any | `?entityType=&entityId=&action=<prefix>&page=` | `200 { items[], total }` |
| GET | `/api/tickets` | any | – | `200 { tickets[] }` |
| POST | `/api/assistant` | any (actions inside need initiate) | `{ message }` | `200 { intent, ok, text, rows?, links? }` |
| GET/POST | `/api/mock/*` | public (stands in for the vendor) | same as `attachments/api-documentation.md` | same as the Python mock |
| GET | `/api/mock/admin/outage` | any | – | `{ outages: { commerce, payments, shipping } }` |
| POST | `/api/mock/admin/outage` | manager | `{ service: commerce\|payments\|shipping, down: boolean }` | simulate an outage |
| POST | `/api/mock/admin/reset` | manager | – | reset ported mock state to `business_data.json` |

## Project layout

```
prisma/schema.prisma, migrations/, seed.ts
src/lib/auth.ts            sessions, PERMS matrix, requireRole()
src/lib/integrations/      HTTP/in-process client (timeouts, retries, error log, health) + typed, zod-validated service clients
src/lib/mock/store.ts      TypeScript port of mock_services.py (Postgres-backed)
src/lib/services/          business logic: orders (rules), approvals, workflows (engine), webhooks, sync, queries, assistant
src/app/api/**             REST route handlers (thin: auth → validate → service)
src/app/(app)/**           server-rendered pages
tests/                     Vitest suites
attachments/               provided mocks, data and API docs (unchanged)
```
