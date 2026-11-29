# Working notes / running TODO

Started: 2026-11-28 15:11 IST. Feature freeze at ~21:40 IST (6.5h), hard stop ~23:10 IST.

## Agreed decisions
1. Sync vs webhook conflicts: each order/payment/shipment tracks `statusSource` + `statusChangedAt`. Sync overwrites
   a webhook/app-sourced status only when upstream carries a newer timestamp (only shipments have `updated_at`);
   otherwise local value is kept and `upstreamStatus` records the drift.
2. Four-eyes: a manager cannot approve a refund they requested. Workflow-created requests (requestedBy = system) can be
   approved by any manager.
3. Operator + Manager can sync and manage workflows; Viewer is read-only everywhere.
4. Prod uses ported mocks at /api/mock/* with state in `MockRecord` Postgres rows (serverless-safe) + outage toggle.
5. Workflows fire on webhooks, on our own cancellations, and on status changes detected by sync (not on first import).

## Done
- [x] Step 1: data model + migrations
- [x] Step 2: auth (DB sessions, bcrypt), requireRole + PERMS matrix, seed (idempotent, deploy-safe)
- [x] Step 3: integration client (timeouts, GET retries w/ backoff, no POST retries), zod-validated typed clients,
      ported mock (Postgres-backed + outage flags), idempotent sync (PARTIAL on outage, drift), webhooks (dedupe,
      stale, re-delivery of FAILED), health banner, single-order refresh (NC-1012 503 -> cached + DEGRADED)
- [x] Step 4: orders list (server-side search/filter/pagination), detail (timeline, audit, drift), cancel, refund request
- [x] Step 5: approvals queue (approve / reject with note / retry failed execution), atomic claim, four-eyes rule
- [x] Step 6: workflow engine + create/edit/enable/disable form, run history; seeded example workflows
- [x] Step 7: dashboard from DB queries
- [x] Step 8: rule-based assistant reusing services + permissions
- [x] Step 9: loading/error/not-found states, empty states in every table
- [x] Tests: 49 passing (Vitest, real Postgres test DB); mutation-checked two rules
- [x] README (setup, env, API reference), DECISIONS.md draft (for candidate review)
- [x] Manual smoke test locally against the real Python mock (all roles, all flows)

- [x] Public repo: https://github.com/notlevi911/infinex-ops-control-center
- [x] Deployed: https://infinex-ops-control-center.vercel.app (Vercel + Neon free via `vercel integration add neon
      --no-env-pull`, so DB credentials never touched this folder; deployment protection already off)
- [x] Live smoke test per role: 403s for viewer/operator where expected, 422 business rules, refund approve ->
      Payment API succeeded, double approve 409, webhook dedupe, outage -> PARTIAL sync + banner + cached data.

## Left
- [ ] Candidate review of DECISIONS.md wording
- [ ] Submit t6 (only when the candidate asks)

## Deploy notes
- First prod deploy uploaded the local gitignored .env (Vercel CLI doesn't use .gitignore), so the build's initial
  sync tried 127.0.0.1:8765 and FAILED. Added .vercelignore and redeployed; that failed run + its 6 integration
  errors remain in prod history as an honest record.
- `vercel link` wrote a VERCEL_OIDC_TOKEN into .env.local; deleted immediately (folder is uploaded on submit).

## Findings during build (worth mentioning)
- zod 4 applies .default() inside .partial(): PATCH {enabled:false} would have wiped actionConfig. Fixed + tested.
- Prisma's own dotenv loading re-populated a deleted INTEGRATION_BASE_URL in tests, so tests hit the Python mock.
  Fixed by setting vars to "" in tests/setup.ts.
- Mutation testing showed the "order status shipped/delivered" cancel rule was masked by the shipment rule in this
  dataset; added unit cases where order status alone must block.
- **Post-deploy bug (fixed):** the dashboard and Integrations pages crashed for operator/manager with "Something went
  wrong". They passed a function prop (`success`) from a server component to the client `ActionButton`, which React
  can't serialize. Viewers don't get the Sync button, so they never hit it, and my smoke tests only rendered pages as
  viewer. Fixed with a client `SyncButton`, then rendered every page as every role to check.
