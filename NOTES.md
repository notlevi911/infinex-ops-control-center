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
- [x] Step 1: data model + initial migration

## Left
- [ ] Step 2: auth + requireRole + seed
- [ ] Step 3: integration clients, sync, webhooks, health banner
- [ ] Step 4: orders list/detail, cancel, refund request
- [ ] Step 5: approvals queue
- [ ] Step 6: workflow engine + UI
- [ ] Step 7: dashboard
- [ ] Step 8: assistant (optional)
- [ ] Step 9: loading/empty/error states
- [ ] Tests, README, DECISIONS, deploy, submit
