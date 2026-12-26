# Phase 0 implementation handoff

Latest implementation, verification and release decision: [FINAL_STATUS.md](FINAL_STATUS.md). The original implementation record below is historical and retained for provenance; its earlier missing-file statements and test counts are superseded by the final status and [FOLLOWUP.md](FOLLOWUP.md).

## Final continuation evidence (2026-12-26)

- Five additional forward-only migrations complete the Phase 0 chain: verified function security, operation-linked refunds, webhook/cycle compatibility, remaining definer security and a tenant-guarded entitlement snapshot RPC. No migration was applied to Supabase; the available database endpoint failed certificate verification and no staging target was identified.
- Webhook audit compatibility, retry behavior, subscription activation without checkout, invoice replay, cycle initialization, handset activation and cross-company entitlement denial pass in a local in-memory PGlite fixture generated from the supplied catalog snapshot. The fixture is not a live-equivalent database.
- Latest complete repository run: **51 test files, 210 tests passed** after updating the replay test to verify capture/finalization retry. TypeScript check passed. `git diff --check` passed.
- The detailed staging limitation and remaining release blockers are in [FINAL_STATUS.md](FINAL_STATUS.md). Local checks do not establish a clean production deployment or regulatory compliance.

Branch: `phase0/security-integrity`. Baseline commit: `6e8d3096c460e302a04b894434fa8591cc6cbe17`. Evidence: supplied Supabase catalog snapshot captured 2026-12-25 14:25 UTC and repository callers/migrations. No production migration, data, configuration or permission changes were executed.

**Phase 0 is partially implemented and is not ready for production deployment.** Missing live function bodies block the reproducible baseline, operation-linked compensation and financial transaction validation. The passing tests below do not remove those blockers.

## Delivered corrections

| Area | Implemented behavior | Verification and limits |
|---|---|---|
| Administrator authorization | Protected `admin_users.user_id` membership and recognized roles; editable metadata no longer grants admin access. Login checks the server endpoint. Missing legacy `is_active` column has a narrow compatibility fallback; other errors deny access. | Five authorization tests; existing seat/profile flow passes. Confirm intended administrators have protected membership before deployment. |
| Database privileges | Enable RLS and revoke client access on 35 private tables; preserve service-role CRUD. Restrict identified server-only RPC overloads, sensitive views, sequences and audit writes. Add self-profile and tenant audit-archive policies. Tighten future object defaults for the migration executor. | SQL tests exercise actual PostgreSQL role denials in PGlite. Unknown legacy definers and defaults owned by other roles still require review. |
| Serial identity | Remove only verified `idx_labels_units_company_gtin_unique`, after confirming company/serial uniqueness. Multiple units may share a GTIN. Same-company serial reuse remains prohibited across GTINs and PIC. | SQL tests cover same GTIN, duplicate serials, PIC/null GTIN and separate tenants. No identity contract relaxation. |
| Packaging | Add company-scoped box/carton SSCC uniqueness and composite parent FKs. New `phase0_aggregate` locks the tenant, parent and children, validates the complete requested set and disallows silent reassignment. Routes return the actual affected count. | SQL and handler tests cover all three levels, missing/foreign codes, replay and rejection rollback. Historical FK violations are not validated automatically. This is code-to-parent mapping, not a newly delivered physical scanner workflow. |
| ERP unit import | Count returned persisted IDs, preserve partial counts and report failed compensation. Do not infer a safe refund from a transport error, absent representation or possibly truncated representation. | Six insertion tests plus existing ERP unit/SSCC route tests. Missing live refund RPC and its accounting contract remain blockers. An uncertain count is not certified as the final database total. |
| Generation retries | New service-only ledger claims `(company_id, request_id)` before unit/SSCC generation. Require request IDs, reject changed payload/actor/endpoint reuse, replay recorded responses, and retain uncertain claims. Forms reuse the ID after uncertain failures while mounted. | Six request-handler tests plus SQL uniqueness/permissions test. Single-process concurrency test proves handler arbitration with a simulated atomic store; native multi-connection financial concurrency is untested. |
| Webhook audit | Read richer schema when available; fall back only on recognized missing-column errors to live `processed/created_at` schema. Return unknown fields as null and reject unavailable status filters. Never select webhook payloads for this display. | Four compatibility tests plus existing webhook/reconciliation tests. Payment processing function bodies and their internal table compatibility remain unverified. |

The ledger stores failed responses as well as successful ones: `completed` means the HTTP result was recorded, not that generation or compensation succeeded. Claims do not expire automatically. The existing request ID connects the ledger, `code_generation_batches.request_id` and consumption request names. It does **not** make generation, quota consumption, insertion and compensation one database transaction. Existing legacy response records remain readable through the original generation handlers. Subscription cancellation's separate idempotency implementation was not changed.

## Forward migrations and functions

Apply none of these to production until the deployment gates below pass. Historical migrations were not edited or marked applied.

| Order | Migration | Effect |
|---|---|---|
| 1 | `supabase/migrations/20261225010000_phase0_restrict_privileged_access.sql` | Permissions, RLS and default grants for verified objects; existing routine bodies retained. |
| 2 | `supabase/migrations/20261225020000_phase0_serial_and_packaging_integrity.sql` | Guarded GTIN-index removal, packaging keys/FKs and new atomic aggregation RPC. |
| 3 | `supabase/migrations/20261225030000_phase0_generation_operations.sql` | New private request ledger and uniqueness/result constraints; no existing financial tables changed. |

New function: `public.phase0_aggregate(uuid,text,text,text[])`, `SECURITY INVOKER`, executable only by `service_role` among application roles. No existing function body was replaced. ACL changes enumerate all existing overloads of the following names:

- `consume_entitlement`, `refund_entitlement` (only if present), `apply_cycle_reset` (only if present).
- `process_payment_intent_capture`, `process_razorpay_webhook_event`, `finalize_paid_quote`.
- `admin_company_bonus_quota_mutation`, `admin_company_freeze_mutation`, `admin_company_soft_delete_mutation`, `admin_company_reset_trial_mutation`.
- `next_sscc_serial_refs`, `activate_plant_atomic`, `create_seat_invitation_atomic`, `accept_seat_invitation`, `deactivate_seat_atomic`, `activate_handset_v2`.

No absent refund/reset routine was invented. No old table/function was deleted. The explicitly identified incorrect GTIN index is the only existing index removed.

## Files changed

| Group | Files |
|---|---|
| Auth | `lib/auth/admin.ts`; `lib/auth/admin.test.ts`; `app/api/auth/admin-access/route.ts`; `app/login/page.tsx` |
| Aggregation | `lib/aggregation/handler.ts`; `lib/aggregation/handler.test.ts`; `app/api/aggregation/unit-to-box/route.ts`; `app/api/aggregation/box-to-carton/route.ts`; `app/api/aggregation/carton-to-pallet/route.ts` |
| ERP | `lib/erp/unitInsert.ts`; `lib/erp/unitInsert.test.ts`; `app/api/erp/ingest/unit/route.ts` |
| Webhook audit | `lib/admin/webhookEvents.ts`; `lib/admin/webhookEvents.test.ts`; `app/api/admin/audit/webhook-events/route.ts` |
| Generation | `lib/codeGeneration/operation.ts`; `lib/codeGeneration/operation.test.ts`; `app/api/unit/create/route.ts`; `app/api/sscc/generate/route.ts`; `app/dashboard/code-generation/unit/page.tsx`; `app/dashboard/code-generation/sscc/page.tsx` |
| SQL | The three migrations above; `supabase/audit/phase0-live-definitions.sql` (read-only collector, not a migration) |
| Validation/docs | `tests/phase0/database.test.ts`; `package.json`; `package-lock.json`; `docs/phase0/IMPLEMENTATION.md`; this report |

Only new dependency: development-only, pinned `@electric-sql/pglite@0.6.4`. No application dependency or runtime engine change. The isolated test runtime was Node 24.24.0, matching the repository's Node 24 requirement.

## Tests executed

| Check | Result |
|---|---|
| Existing baseline | 39 files, 121 tests passed before corrections. |
| Admin/security targeted runs | Administrator tests and existing seat flow passed; 11-test SQL/admin run passed after privilege migration. |
| Serialization/aggregation targeted run | 26 tests passed. |
| ERP/webhook targeted run | 17 tests passed across five files. |
| Generation migration and guard | 21 tests passed, including real isolated SQL role/constraint checks. |
| Full Node 24 suite | **45 files, 162 tests passed**. Includes existing ERP, pricing, subscription, checkout/finalization, Razorpay, handset, scanner verification, scan logs, history and parser tests. |
| Final focused checks after review | **27 tests passed** across generation operations, database fixtures and ERP insertion. Includes one additional truncated-result test, bringing the repository total to 163 tests; the complete 163-test suite was not rerun because only this covered scope changed. |
| TypeScript | `tsc --noEmit --incremental false` passed, including the final route/form changes. |
| Whitespace patch check | `git diff --check` passed. |

Commands used `npm exec --yes --package=node@24 -- node --preserve-symlinks --preserve-symlinks-main` followed by `node_modules/vitest/vitest.mjs run` or `node_modules/typescript/bin/tsc --noEmit --incremental false`. Test escalation was needed for local tool access to parent directories; no production access was involved.

PGlite tests use simplified PostgreSQL fixtures. Existing quota/payment/SSCC routines are deliberately stubbed **only for ACL tests**, so the allocation test proves authorized access to the fixture, not the correctness of the deployed allocator. The new aggregation function and all three new migrations execute as written against those fixtures. These tests are not a reconstruction of the 81-table Supabase database.

No production build, browser end-to-end run, physical print/scan test or Android build was performed. Existing DataMatrix compatibility and parser tests passed; this does not independently certify printed GS1 symbols, CSV/label rendering or regulatory compliance. Company setup, SKU UI, search/report UI and the complete invoice/renewal/timeout cycle still require staging acceptance tests.

## Remaining release blockers and risks

| Priority | Blocker / risk | Required next action |
|---|---|---|
| P0 | Live tenant, entitlement, payment, activation, traceability and SSCC bodies are unavailable. Metadata signatures/fingerprints are insufficient. | Obtain redacted live definitions and ownership/ACLs using authorized certificate-validated read-only access. The supplied collector selects all public function definitions and enum labels; review literals privately before sharing. Do not weaken TLS to obtain them. |
| P0 | No reproducible full baseline; 109 local versions are unrecorded although effects exist. | Create a sanitized authoritative schema baseline; restore twice into isolated Supabase/PostgreSQL 17 and compare catalogs. Do not replay or repair historical migration history. |
| P0 | `refund_entitlement` absent; operation-linked compensation and atomic generation/quota transaction unresolved. Existing unit/SSCC rollback paths remain unverified. | Inspect live consumption ledger, subscription-period and top-up rules; design bounded, idempotent compensation linked to original debits. Exercise partial commit, duplicate/refund retry, concurrent debit and period-rollover failures before release. |
| P0 | Payment overload internals, renewal/invoice finalization and retry-after-timeout behavior cannot be proven by mocked tests. | Identify active overloads from callers and live bodies; validate against the full isolated baseline with duplicate and failed events. Preserve financial rules. |
| P0 | Security coverage is incomplete for unknown legacy definers, tenant helpers, other owners' default grants and remaining direct-client table/column privileges. | Complete caller and role matrix against the full baseline and Android client. Confirm every service-role route scopes tenant-owned objects; do not treat this branch as a repository-wide security certification. |
| P1 | Packaging duplicates may prevent index creation; preexisting cross-company links remain under `NOT VALID` FKs. | Run read-only aggregate/conflict checks first. Resolve individual historical conflicts with approval; validate FKs in a later migration. Never delete records automatically. |
| P1 | Box direct `pallet_id` and carton-derived pallet relationships may disagree within a tenant. | Reconcile the intended hierarchy contract and historical rows before enforcing additional same-tenant hierarchy consistency. New composite FKs address tenant ownership, not every packaging invariant. |
| P1 | Uncertain generation claims remain processing until reconciled; mounted-page retry IDs do not survive reload. | Retain operation IDs in clients and operational support records. Reconcile against batches, generated rows and consumption logs before allowing another attempt. Do not delete/expire claims to recover availability. Add durable browser retry storage/recovery once the operation reconciliation contract is verified. |
| P1 | ERP's existing SELECT/INSERT session race can return an error to a losing concurrent claimant, though the unique key prevents that loser from starting import. | Add bounded re-read/replay behavior and native concurrent import tests after confirming the live session schema/transaction contract. |
| P1 | Private-table/view grants may affect clients outside this repository. Full Android source and deployed client inventory are unavailable. | Test legitimate owner, active seat, plant, handset and administrative workflows on staging before applying restrictions. |
| P1 | New APIs require SQL first and generation clients must send a stable request ID. | Rehearse deployment sequencing and communicate the required request header to external generation callers. Existing ERP routes already require idempotency keys. |

## Safe completion and deployment order

1. Collect and privately review the missing live function bodies, dependency definitions and a schema-only export. Confirm the deployed app revision, exposed schemas, scheduled jobs and actual role/default privileges. No function execution is needed for this collection.
2. Establish the reviewed full baseline in an isolated environment, including Supabase-managed schemas and representative synthetic owner/seat/plant data. Compare schema and permissions with the supplied snapshot and current live metadata. Repeat the restore independently.
3. Run read-only duplicate SSCC, composite-FK conflict, serial-key and administrator membership checks. Check all browser, server, ERP and Android callers affected by revoked privileges. Stop on unexpected objects or incompatible data.
4. Apply only the three new migrations to the isolated baseline in order. Run role-denial tests and real multi-connection generation, aggregation and import tests. The migration transactions and five-second lock timeout fail rather than partially applying their DDL; test failure/rollback paths too.
5. Implement the blocked financial/tenant/legacy corrections only after the required definitions are verified. Use separate forward migrations. Add operation-linked debit/refund tests, payment event replay/renewal/invoice tests and historical FK validation after approved reconciliation.
6. Rehearse the complete UI/API regression matrix: login, company/SKU setup, GS1/PIC generation, CSV and labels, SSCCs, ERP, quota/subscriptions, payment flows, Android scans, hierarchy searches and reports. Test the baseline and corrected schema with realistic synthetic data.
7. Only after review and explicit deployment approval: take the approved recovery snapshot, capture ACLs/definitions, apply the approved SQL before compatible application code, monitor denials and reconcile pending operations. This branch has not performed this step.

Rollback must preserve data and security boundaries. Retain additive structures and operation records. Do not automatically restore public mutation privileges. Do not recreate the old company/GTIN unique index after multiple units have been generated, or delete units to make it fit. A code rollback must remain compatible with retained grants and must not bypass the request ledger after it has accepted work. Failed migration transactions can roll back as a unit; post-deployment financial outcomes require reconciliation, not counter resets or record deletion.

## Compatibility statement

Plan prices, limits, subscription rules, billing calculations, scanner payload formats, serial format and existing function bodies were not changed. Existing automated ERP, billing/subscription, Razorpay and scanner API tests pass. ERP successful bulk counts are intentionally corrected; aggregation now rejects incomplete/foreign sets and reassignment; generation now requires a stable request ID; metadata-only administrators are intentionally denied. Full deployed compatibility, hardware output and financial integrity remain **unverified** until the stated staging and live-definition gates pass.
