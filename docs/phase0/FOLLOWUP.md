# Phase 0 continuation: verified function security and quota compensation

> **Superseding update (2026-12-26):** The earlier blockers below concerning missing `apply_cycle_reset`, webhook columns, handset fingerprint insertion and recursive trace traversal are addressed by migrations `20261226030000` through `20261226050000` and local PGlite verification. The historical body-export and staging-baseline limitations remain: no certificate-validated staging database was available. See [FINAL_STATUS.md](FINAL_STATUS.md) for the current release decision and final test evidence.

**Status: Phase 0 still blocked.** Implementation and local testing completed on `phase0/security-integrity`; no production access, deployment or migration execution occurred. Earlier committed corrections were retained. This report supersedes the previous missing-file follow-up.

## Evidence reviewed

Read the actual supplied filenames: `docs/phase0/Pasted text(4).txt` (final reconciliation), `docs/phase0/Pasted text(5).txt` (live critical-function definitions), `VALIDATION.md` and the previous `FOLLOWUP.md`. Reviewed existing branch changes, application callers and the previously supplied catalog metadata. �Live� means these supplied snapshots, not a fresh database connection. The two supplied text files remain unmodified and untracked.

The export establishes that the authoritative consumer debits **usage_counters and company_addon_topups**. It does not debit quota_allocations or legacy company balance columns. The missing refund contract has now been implemented against that verified model. Prices, plans, subscription eligibility, base-first consumption and FIFO top-up selection remain unchanged.

## Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261226010000_phase0_verified_function_security.sql` | Explicit-signature ACL and search-path hardening for 23 reviewed existing overloads; revoke client schema CREATE privileges. |
| `supabase/migrations/20261226020000_phase0_operation_linked_refunds.sql` | Guarded consumer replacement, private debit-source/refund ledgers and operation-linked refund RPC. |
| `lib/entitlement/canonical.ts` | Refund RPC requires original consumption ID and explicit refund ID. |
| `lib/entitlement/enforce.ts` | Stable refund IDs, original debit IDs retained in batches, failed compensation reported. |
| `lib/codeGeneration/compensation.ts` | Confirm tenant-scoped deletion before refund; reject uncertain insert outcomes; propagate refund failures. |
| `app/api/unit/create/route.ts` | Per-batch debit references; safe deletion/refund; no refunds for uncertain writes. |
| `app/api/sscc/generate/route.ts` | Per-level debit references; checked inserts and tenant-scoped rollback. Identifier generation and output data remain unchanged. |
| `app/api/erp/ingest/unit/route.ts` | Link existing eligible partial refunds to the batch debit. |
| `app/api/erp/ingest/sscc/route.ts` | Link refunds to level debits, exclude ambiguous write failures from automatic compensation, preserve known imported counts. |
| `lib/erp/unitInsert.ts`, `lib/erp/unitInsert.test.ts` | Reuse the PostgreSQL-rejection classifier; exclude SQLSTATE 40003 (unknown completion) and test that exclusion. |
| `tests/phase0/fixtures/live-quota-payment-functions.sql` | Reviewed consumer and both payment-capture bodies; no customer records or credentials. |
| `tests/phase0/financial-functions.test.ts` | PostgreSQL ACL, actual payment-capture and quota/refund tests. |
| `lib/entitlement/refund.test.ts` | Caller linkage, retry IDs and failure propagation. |
| `lib/codeGeneration/compensation.test.ts` | Tenant-scoped deletion, uncertain inserts and rejected refunds. |
| `docs/phase0/VALIDATION.md`, `docs/phase0/FOLLOWUP.md` | Updated handoff and limitations. |
| `supabase/migrations/20261226030000_phase0_webhook_cycle_compatibility.sql` | Adds legacy-compatible webhook fields and synchronization, event retry/audit handling, a current-period usage-preserving cycle initializer, corrected trace traversal and handset activation compatibility. |
| `supabase/migrations/20261226040000_phase0_remaining_definer_security.sql` | Retains legacy objects while restricting public definer execution and requiring protected super-admin membership in admin mutation bodies. |
| `supabase/migrations/20261226050000_phase0_entitlement_snapshot_tenant_guard.sql` | Preserves the existing entitlement calculation behind an authenticated company-owner/active-seat membership guard. |
| `tests/phase0/fixtures/catalog-public-tables.sql`, `catalog-public-access.sql`, `live-critical-functions.sql` | Synthetic catalog-derived schema and supplied function definitions for isolated integration validation. |
| `tests/phase0/compatibility.integration.test.ts`, `app/api/razorpay/webhook/route.test.ts` | Webhook retry/schema, cycle, snapshot tenant, SSCC, trace and handset compatibility coverage; replay test now verifies downstream idempotent recovery. |

## Migrations, functions and permissions

Apply none to production in this task. These two forward migrations follow the three existing Phase 0 migrations; historical migrations are not replayed, edited or repaired.

Migration 4 uses explicit signatures for both payment capture overloads, `finalize_paid_quote`, `process_razorpay_webhook_event`, `consume_entitlement`, legacy quota consumption/refund, both SSCC allocators, both seat invitation and acceptance overloads, seat deactivation, plant activation, handset activation, four admin mutation names (including both bonus overloads), `create_full_hierarchy` and `full_trace_hierarchy`.

For these 23 signatures, PUBLIC/anon/authenticated execution is revoked and service_role execution is retained. Fixed search paths put pg_catalog first, trusted public/extensions next and pg_temp last. Client CREATE on public/extensions is revoked. Payment bodies, duplicate-payment checks and Razorpay signature-verification routes are unchanged. The current four-argument payment capture path is tested against its actual exported body. Trigger execution is unchanged. `is_company_member` remains available for existing RLS use; the pure `make_sscc` helper is unchanged.

These RPCs are **trusted-server-only**, not authenticated-client RPCs. A service-role credential intentionally spans companies; application routes must resolve and authorize the company before invoking it. Caller-supplied company or actor IDs do not confer client execution rights. ACL tests are not proof that every external service-role caller is correctly authorized.

Migration 5 checks the original consumer body fingerprint before replacement and aborts on unexpected drift. It adds `entitlement_consumption_sources` and `entitlement_refunds`, both RLS-enabled, with no client privileges. Service role has SELECT on the new ledgers; the definer functions perform writes. Existing balances and historical usage are not reset or backfilled.

New signature: `public.refund_entitlement(uuid,public.entitlement_key_enum,integer,text,text)`. Parameter order is company, metric, quantity, refund request ID, original consumption request ID. Both quota RPCs are service-role-only with fixed search paths. No legacy four-argument refund overload is introduced.

## Refund behavior

- Every new successful consumption atomically records the exact base period and FIFO top-up IDs/quantities debited. Reusing a consumption ID with a different metric or quantity is rejected.
- Refunds lock the company in the same order as consumption, require a matching original consumption and source manifest, and reverse only those recorded sources. Top-ups are reversed in reverse allocation order, then base usage.
- Same refund ID and same payload returns the recorded result. Changed payloads are rejected. Multiple distinct partial refunds cannot exceed the original debit.
- All source reversals and refund audit entries share one transaction. A missing counter, insufficient recorded usage or other reconciliation error rolls the entire refund back.
- Historical consumptions without manifests cannot be automatically refunded. Closed or changed active base periods (including same-day rollover) and expired/ineligible top-ups are rejected for reconciliation; no credit is transferred into a different period. Historical positive usage events are retained, with compensation recorded separately in the operation/refund logs.
- Application compensation uses `${consumptionRequestId}:refund`. It does not silently retry a changed quantity under a different ID. The SQL contract permits distinct explicitly identified partial refunds, bounded by the original debit.
- Uncertain network/insert outcomes and unconfirmed deletions retain quota pending reconciliation. A failed refund is surfaced as `QUOTA_RECONCILIATION_REQUIRED`. A stable debit/refund ID permits safe investigation and retry; it does not make the whole HTTP generation flow one database transaction.

## Validation

All database tests run against synthetic local PostgreSQL fixtures through PGlite. No production connection is used.

| Check | Result and limits |
|---|---|
| Full suite | **50 files / 198 tests passed.** Includes existing billing/pricing/subscription, webhook, ERP, scanner/handset, seat/profile, plant, aggregation, search, report CSV and DataMatrix compatibility tests. |
| New financial SQL tests | **10 passed.** Real exported four-argument capture body: success, duplicate, conflict, invalid amount and no unpaid-to-paid transition on invalid calls. Actual revised consumer/refund: source accounting, changed-payload rejection, retry idempotency, partial bounds, cross-company source denial, rollback on counter mismatch, closed/expired source rejection. |
| New caller/compensation tests | **8 passed.** Stable debit/refund references, partial-batch compensation, error propagation, scoped deletion and uncertain insert handling. |
| Focused Phase 0 run | **8 files / 52 tests passed** before the two final edge-case additions; both additions are included in the final full suite. |
| TypeScript | Final `tsc --noEmit --incremental false` passed (exit 0), including all new test files. |
| Patch formatting | `git diff --check` passed. |

**Superseding local validation:** after webhook and handset SQL corrections, the PGlite compatibility suite passed **12/12**. The final complete suite and TypeScript result are recorded in [FINAL_STATUS.md](FINAL_STATUS.md).

Commands used Node 24 through `npm exec --yes --package=node@24 -- node --preserve-symlinks --preserve-symlinks-main`, followed by `node_modules/vitest/vitest.mjs run` (full/focused selections) or `node_modules/typescript/bin/tsc --noEmit --incremental false`.

The SQL snapshot helper is an explicit **test stub** because `get_company_entitlement_snapshot` was not included in the supplied function-body export. Other privileged-function signatures use ACL placeholders; the tests do not certify their business behavior. Existing webhook/finalization/activation handler tests mock RPC execution. No native multi-connection race test, complete Supabase staging migration, physical printer/label test or Android build was run. Existing pre-printed-label rendering and the recursive trace RPC are not certified by the passing suite.

## Remaining blockers and uncertainties

| Priority | Finding | Required next step |
|---|---|---|
| P0 | Actual `process_razorpay_webhook_event` writes payload_json, correlation_id, received_at, processing_status and retry_count absent from the supplied webhook_events table. Subscription paths also call missing `apply_cycle_reset`. | Reconcile the webhook table contract and obtain the intended cycle-reset accounting contract in staging. ACL hardening is complete; operational webhook success is not certified. |
| P0 | Actual `finalize_paid_quote` calls missing `apply_cycle_reset` for plan activation. Its effects span quota_allocations while the canonical consumer uses counters/top-ups. | Resolve reset/period semantics against the live snapshot helper and all current server callers. Do not invent resets or change plans/quotas to bypass the missing dependency. |
| P0 | Full snapshot-helper body and a reproducible live-equivalent baseline are unavailable; financial concurrency has not been tested with independent database connections. | Export the missing helper/dependencies, build an isolated staging baseline, then run parallel consume/refund/payment retries and complete signed webhook/finalization scenarios. |
| P1 | Exported `activate_handset_v2` omits required device_fingerprint and uses ON CONFLICT(company_id,device_id) against a partial live index. | Confirm intended fingerprint/index and activation contract. Preserve current Android API until this is established. |
| P1 | The 11-argument admin bonus function references absent company_bonus_quota. Legacy quota functions use a different balance model; current repository callers for these legacy functions were not found. | Clarify intended legacy/external callers and authoritative administrative adjustment path. Bodies were deliberately not rewritten; client access is restricted. |
| P1 | Exported full_trace_hierarchy has tenant predicates but its downward recursion repeats the parent as code, permitting nontermination for a parent with children; upward cycles also lack a guard. | Specify and test the intended traversal against representative hierarchy data before replacing the trace body. Permissions/path are hardened; traversal behavior is unchanged. |
| P1 | Three-argument payment capture coexists with a four-argument overload having a default last argument. Legacy three-argument callers may face ambiguous resolution. | Inventory external callers before removing an overload/default. Current server path supplies all four arguments. |
| P1 | Historical debit source details cannot be reconstructed from aggregate operation responses; uncertain prior generation claims require reconciliation. | Review individual outstanding operations against persisted codes and accounting evidence. Do not bulk-credit historical balances. |

## Safe staging order and rollback considerations

1. Preserve a staging backup and function/schema/ACL snapshot. Confirm the two supplied exports still match the target. Identify all external service-role and legacy RPC callers.
2. Resolve the missing live dependencies above and establish a representative staging baseline. Do not replay the historical migration directory blindly.
3. Check staging migration history and apply only unapplied Phase 0 migrations in their documented order, followed by the explicit-signature security migration. A missing signature fails the transaction for review rather than being silently skipped.
4. Pause staging generation/import workers, apply the guarded refund migration, and deploy the matching caller changes together. Do not run new callers against the absent old refund contract. Confirm function ownership and protected schema CREATE privileges.
5. Run tenant denial tests, successful/duplicate/invalid financial flows, same/deviating request retries, concurrent debits/refunds and activation/trace regressions against real staging definitions. Review outstanding source-less operations separately.
6. On failure, stop affected workers and preserve operation/source/refund ledgers for reconciliation. Prefer forward corrections. Do not drop ledgers, reset balances, restore public financial execution or restore the old consumer after new manifests have been recorded without a reviewed compatibility plan. SQL migration failures roll back their own transactions; no downgrade migration is supplied.

**Final status: Phase 0 still blocked.** The verified security/refund implementation is available for review and staging validation. No production deployment is authorized or performed by this report.
