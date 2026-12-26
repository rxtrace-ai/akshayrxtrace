# RxTrace Phase 0 final status

**Status: Phase 0 is implemented locally but remains blocked for release.** The forward migrations and application changes are committed to `phase0/security-integrity` after local validation. No staging or production database was modified. Staging validation could not be performed because no staging target was identified and the available Supabase connection failed certificate verification; TLS verification was not bypassed.

## Completed fixes

- Restricted reviewed payment, webhook, quota, refund, SSCC, seat, plant, handset, trace and administrative SECURITY DEFINER functions to trusted server execution, with fixed search paths and explicit function signatures.
- Required protected super-admin role records for administrative mutation functions. Kept the unusable legacy bonus overload as a safe erroring compatibility object; retained other legacy functions but restricted their execution.
- Added an operation-linked refund contract using the verified authoritative debit sources (`usage_counters` and `company_addon_topups`). Refunds are atomic, source-specific, idempotent by refund ID, bounded by the unrefunded original debit, and preserve the original quota period/source. Historical consumption without a source manifest is not auto-refunded.
- Added compensation safeguards to unit, SSCC and ERP import paths. Refunds require confirmed tenant-scoped deletion; ambiguous insert/network outcomes remain pending reconciliation rather than receiving an unsafe credit.
- Reconciled the webhook function with the supplied live `webhook_events` contract. Compatibility fields synchronize with legacy `payload`/`processed` columns. Failed event processing remains auditable and retryable under the same event ID; changed event-ID payloads are rejected. The HTTP route retries idempotent capture/finalization after duplicate database event delivery.
- Implemented `apply_cycle_reset` as a current-subscription-period, idempotent initializer. It creates missing current-period counters and records the operation without zeroing or overwriting existing usage. It is not a balance reset.
- Corrected handset activation to use the existing device identity/fingerprint contract and partial-index conflict target. Corrected `full_trace_hierarchy` recursion to visit parents and descendants while staying company-scoped and terminating cycles.
- Added an authenticated tenant guard to `get_company_entitlement_snapshot`; the existing calculation is retained behind the guard, and active owners/seats can read only their own company snapshot.
- Preserved ERP ingestion, CSV/GS1 behavior, pre-printed labels, SSCC formatting, plans, prices, subscription eligibility and existing quota rules. The existing ERP caller changes only add the original debit reference required by the refund contract and avoid compensating unknown insert outcomes.

## Migrations created

Apply only after the staging gates below. These are forward-only migrations; historical migrations were not replayed or repaired.

1. `20261226010000_phase0_verified_function_security.sql` — explicit signature ACL and search-path hardening for reviewed critical routines.
2. `20261226020000_phase0_operation_linked_refunds.sql` — guarded authoritative consumer, source manifest, refund ledger and bounded/idempotent `refund_entitlement`.
3. `20261226030000_phase0_webhook_cycle_compatibility.sql` — webhook schema synchronization/retry, safe cycle initializer, handset compatibility and trace traversal correction.
4. `20261226040000_phase0_remaining_definer_security.sql` — remaining definer ACLs and protected admin mutation checks; retains restricted legacy objects.
5. `20261226050000_phase0_entitlement_snapshot_tenant_guard.sql` — membership-protected snapshot wrapper around the retained calculation.

These follow the existing Phase 0 migrations `20261225010000`, `20261225020000` and `20261225030000`. Before applying, inspect staging migration history and apply only the migrations not already applied.

## Functions and permissions changed

The migrations secure `process_payment_intent_capture` overloads, `finalize_paid_quote`, `process_razorpay_webhook_event`, `consume_entitlement`, legacy quota functions, `refund_entitlement`, `apply_cycle_reset`, both SSCC allocators, seat invitation/acceptance/deactivation, plant and handset activation, admin bonus/freeze/reset/soft-delete mutations, `create_full_hierarchy`, and `full_trace_hierarchy`. Client execution is revoked for server-only routines. The RLS membership helper remains callable where policy evaluation requires it. The authenticated entitlement snapshot entry point checks owner or active-seat membership. Admin routines verify the requested actor in protected `admin_users` records.

The three-argument payment capture object is retained under the name `phase0_legacy_payment_intent_capture`; repository routes use the four-argument canonical overload. External callers must be inventoried before rollout. The legacy 11-argument bonus function is retained but fails safely because its referenced bonus table is absent from the verified schema. No unrelated function/table is deleted.

## Refund behavior

Each new successful consumption records the exact base-period and FIFO top-up sources debited. A refund supplies both its own stable request ID and the original consumption request ID. Repeating the same refund returns the same result; changing its payload is rejected; distinct partial refunds cannot exceed the original debit. Source reversals and refund logs commit in one transaction. Period changes, missing counters, missing historical source manifests and expired/ineligible top-ups fail closed for reconciliation. Existing balances and historical usage are not reset or backfilled.

## Webhook and cycle-reset result

The webhook function now writes fields supported by the reconciled forward schema while retaining old column compatibility. A duplicate processed event can safely reach idempotent application capture/finalization, which covers a timeout after database audit completion. A retryable failed event retains its audit row and increments retry count on retry.

Cycle reset does not clear prior usage. It accepts only a period that matches the company’s current active subscription, adds absent counter rows for that period, and records an idempotent operation. This preserves current-cycle accounting and historical records.

## Legacy-function decisions

- Keep historical functions/tables unless dependency evidence supports removal; restrict unsafe client execution.
- Keep the old three-argument capture implementation under a service-only compatibility name while repository callers use the current four-argument signature.
- Keep the absent-table 11-argument quota bonus path as a restricted, safe failure instead of silently changing billing storage.
- Keep the original entitlement calculation under a restricted internal name; expose the same calculation through the membership-checked RPC.
- Do not automatically refund source-less historical debits or reconcile uncertain generation rows. Review those operations individually against code and accounting evidence.

## Tests and local validation

The final run must be recorded here after the post-fix full suite. The PGlite integration fixture is synthetic and based on supplied catalog metadata; it is not a full Supabase baseline or a substitute for staging.

- Full Vitest suite: 51 files / 210 tests (run after the webhook replay test update).
- Focused compatibility suite: 12 tests covering migration application, definer ACL/search paths, cycle idempotency and preserved usage, webhook audit/retry, snapshot tenant denial, SSCC authorization, handset activation, RLS denial and trace recursion.
- Financial function suite: 10 tests for actual exported payment capture and operation-linked consume/refund semantics.
- TypeScript: `tsc --noEmit --incremental false` passed.
- Patch validation: `git diff --check` passed.
- Not run against staging: full database integration, migration history reconciliation, independent-connection concurrency, real signed payment provider callbacks, Android build/device tests, and hardware printing/scanning.

## Staging validation result

**Not performed; release blocker.** The local environment did not expose an identified staging database or Supabase connector. A read-only connection attempt to the configured endpoint failed certificate verification. The connection was not retried with certificate checks disabled, and no database statements were sent. The PGlite tests prove the migration SQL can apply to the supplied synthetic catalog fixture only.

Before release, obtain an identified staging target using validated TLS, snapshot its current schema/ACL/migration history, compare supplied exports with live definitions, and apply only unapplied forward migrations in order. Run cross-company denial, payment success/duplicate/invalid, webhook retry/audit, quota/refund concurrency and idempotency, SSCC, admin/seat/plant/handset, ERP, CSV, GS1 and scanner regression scenarios. Review all external service-role and legacy RPC callers. Do not deploy to production from this report.

## Production deployment instructions

No production deployment was performed or approved here. After staging evidence and release approval:

1. Snapshot production schema, privileges and migration history through certificate-validated read-only access. Confirm all external callers and review uncommitted historical reconciliation findings.
2. Back up production and schedule a maintenance window for generation/import workers before changing quota consumption/refund behavior.
3. Verify staging passed all checks and that the exact migration files match the reviewed commit. Apply only unapplied forward Phase 0 migrations in timestamp order; do not reset, replay historical migrations or repair migration history.
4. Deploy the matching application commit with the schema changes. Keep workers paused until refund RPC and caller versions align.
5. Run limited authenticated smoke checks and observe webhook, payment, quota, generation and ERP reconciliation logs before restoring full traffic.
6. If any step fails, stop rollout and preserve audit, operation, source and refund rows. Use reviewed forward corrections; do not restore broad client execution, reset balances, drop new ledgers or delete legacy objects as rollback shortcuts.

**Release decision: Phase 0 remains blocked until staging validation, full live-schema reconciliation and required independent-connection financial/security tests pass.**
