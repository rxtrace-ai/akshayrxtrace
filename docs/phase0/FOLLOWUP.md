# Phase 0 follow-up: security checks and missing live evidence

Status: **Phase 0 still blocked.** Continued from commit `68c5cb15` on `phase0/security-integrity`. The working tree was clean at the start; previously committed corrections were inspected and retained.

## Evidence available and missing

Read `docs/phase0/VALIDATION.md`, reviewed the existing branch changes, and inspected current report/search routes, webhook verification and refund callers. The earlier live metadata export is available, but it does not contain the required live function bodies.

Neither `Pasted text(5).txt` nor a separate final Supabase reconciliation audit was located in the repository, supplied attachment directory, Downloads, Documents or Desktop. The older reconciliation request is available, but it is not the final audit. Their absolute paths were requested. These two missing inputs were not represented as read or verified.

Changes requiring live definitions remain paused: financial function bodies/search paths, explicit overload corrections, missing refund implementation, quota source/period semantics, legacy allocators, activation routines, tenant helpers and trace RPC internals. No inference from historical migrations substitutes for these definitions.

## Files changed in this continuation

| File | Change |
|---|---|
| `app/api/reports/trace/route.ts` | Derive audit actor from authenticated identity; ignore caller-supplied `x-actor`. |
| `app/api/reports/recall/route.ts` | Apply the same authenticated audit-actor rule. |
| `app/api/search/route.test.ts` | Eight tests run the existing search route SQL against synthetic PostgreSQL tenant data, with the network pool mocked. |
| `tests/phase0/reports.test.ts` | Four tests cover authentication, tenant parameters, CSV response content and audit-actor integrity. |
| `app/api/razorpay/webhook/route.test.ts` | Four additional cases cover missing/invalid signatures, signed malformed JSON and verified capture routing; record RPC calls for assertions. |
| `docs/phase0/VALIDATION.md` | Link to the latest follow-up evidence. |
| `docs/phase0/FOLLOWUP.md` | This report. |

## Migrations, functions and refunds

- **New migrations: none.** The three earlier forward migrations remain unchanged and unapplied to production.
- **Database functions or permissions changed in this continuation: none.** Their verified live definitions and explicit signatures are needed before the remaining changes.
- **Security issue resolved:** authenticated report users can no longer impersonate another audit actor through a request header. Report output formats and authenticated company resolution are unchanged.
- **New refund behavior: none.** `refundCanonicalEntitlement` still calls the previously expected RPC contract, and `refundEntitlement` still lacks a reference to the original consumption operation. Bounded, idempotent, operation-linked refunds remain a release blocker. No balances or historical usage were modified.

## Validation

All tests use synthetic local fixtures or mocks. No production database connection or mutation was performed.

| Check | Result and scope |
|---|---|
| Initial full suite | 45 files / 163 tests passed before this continuation's changes. |
| New search/report tests | 12 passed. Actual search SQL denies foreign units/boxes/cartons/pallets; tenant filters prevent disclosure through historical cross-tenant links and prevent foreign children inflating counts. Report tests verify the company passed to the RPC, not the unseen RPC body. |
| Focused Phase 0 suite | 6 files / 47 tests passed: search, reports, webhook validation/replay, existing SQL permissions/aggregation, generation idempotency and ERP insertion/refund eligibility. |
| Final full suite | **47 files / 179 tests passed.** Existing seat/profile, plant entitlement, handset/scanner, ERP, billing/subscription, checkout/finalization, parsing and DataMatrix compatibility tests remain passing. |
| TypeScript | Final `tsc --noEmit --incremental false` check passed (exit code 0). |
| Patch formatting | `git diff --check` passed. |

Commands use Node 24 through `npm exec --yes --package=node@24 -- node --preserve-symlinks --preserve-symlinks-main`, followed by `node_modules/vitest/vitest.mjs run` or `node_modules/typescript/bin/tsc --noEmit --incremental false`.

The new webhook tests establish that unsigned or incorrectly signed payloads cannot reach financial RPCs or tracked payment/subscription mutations. Valid signatures use the existing server verification path; payment processing/finalization remain mocked, so these tests cannot certify live SQL idempotency or database-level authorization. No Razorpay verification behavior, prices, plans or billing rules changed.

## Remaining requested checks

| Requirement | Remaining limitation |
|---|---|
| Payment/quote/webhook SQL protection and safe search paths | Blocked on live definitions, all overload signatures and their dependencies. Prior ACL fixture tests pass but are not live SQL business-logic tests. |
| Quota consumption and bounded operation-linked refunds | Blocked on live consumer bodies, operation ledger semantics, authoritative counters and period/top-up restoration rules. No replacement refund SQL was invented. |
| Company A cannot consume/refund Company B quota or change payment records | Existing client-role ACL denial tests pass against fixtures; full tenant-authorized server/RPC behavior remains unverified. |
| SSCC authorization and actual allocation | Existing ACL fixture checks pass. Live allocator behavior and all entry points still require the export. |
| Seat, plant, handset and admin function authorization | Existing application tests pass. Live function privilege/body review remains blocked. |
| Trace reports | Authenticated company is verified at the route boundary. `full_trace_hierarchy` internal filtering remains unverified. |
| CSV, DataMatrix, pre-printed labels and Android compatibility | Report CSV output is exercised and existing parser/component tests pass. No new physical print/scan, browser label-rendering or Android build was performed. These are not certified by the unit suite. |
| Complete Supabase baseline and financial concurrency | Still requires the verified full schema and native multi-connection staging tests. |

Next required input: provide the path or attachment for `Pasted text(5).txt` and the final reconciliation audit. After reviewing them, continue only with explicit-signature forward migrations and operation-linked compensation that preserves the verified authoritative quota model. Passing the local suite does not remove these release blockers. Nothing was deployed.
