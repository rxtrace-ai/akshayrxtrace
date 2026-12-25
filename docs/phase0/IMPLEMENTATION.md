# Phase 0 implementation and deployment gate

Baseline: repository `6e8d3096c460e302a04b894434fa8591cc6cbe17`; supplied catalog snapshot captured 2026-12-25 14:25 UTC, PostgreSQL 17.6. This branch does not deploy to production.

## Implementation map

1. Remove editable-metadata administrator authorization; use protected `admin_users.user_id` membership.
2. Prepare forward-only security corrections for verified objects and server-only callers.
3. Enforce tenant ownership and complete, atomic packaging aggregation.
4. Remove only the obsolete unit company/GTIN unique index. Retain company/serial uniqueness for both GS1 and PIC, matching existing scanner contracts.
5. Correct ERP inserted counts and webhook audit compatibility.
6. Require and atomically claim unit/SSCC request IDs; preserve recorded results and never automatically release uncertain operations.
7. Add focused security/regression tests and record results in [VALIDATION.md](VALIDATION.md).

## Baseline strategy

The 25 recorded migration versions end at `20260127010000`. The 109 later timestamped files are unrecorded, although many of their effects exist. None are safe to replay as a group. All pre-Phase-0 files are historical evidence, not a fresh-install bootstrap. Do not edit their contents, mark them applied, reset production, or infer deployment provenance.

A reproducible baseline is blocked until the authoritative schema-only export includes function bodies, enum/domain definitions, dependencies, ownership and ACLs. The supplied metadata contains fingerprints, not function bodies, and is not an executable baseline. Obtain a redacted schema-only export through authorized certificate-validated access; preserve the raw export privately outside Git. Review secret-bearing literals before committing a sanitized baseline.

Restore that reviewed baseline only into an isolated PostgreSQL 17/Supabase test instance with managed schemas provisioned by Supabase. Compare normalized catalog identities and definitions with the captured source. Then apply only this branch's forward corrections in order. Test a second clean restore before certifying reproducibility. Do not run the historical migration directory against production or a blank database as a substitute.

## Explicit blockers

- Live bodies are unavailable for tenant helpers, quota consumer, payment/webhook routines, activation routines, traceability and SSCC allocators. Do not replace those bodies based on a signature or fingerprint.
- `refund_entitlement` is absent. A safe replacement requires the live consumption/period/top-up contract. No automatic refunds or counter resets may be invented.
- End-to-end atomic generation/consumption/compensation requires that same contract; an HTTP retry guard alone does not satisfy it.
- Isolated PGlite PostgreSQL fixtures now exercise the new SQL, including roles and constraints. A full Supabase baseline/native multi-connection PostgreSQL service and the Android scanner repository remain unavailable. Fixtures and mocked application tests cannot certify deployed RLS, financial SQL concurrency, hardware output or Android compatibility.
- Production app revision, API exposed schemas and scheduler execution remain unverified.

## Deployment and rollback

Do not apply the new migrations until the isolated database tests and caller/permission review pass. Preserve identifiers, plan limits, prices, quota rules and historical records. Take an approved recovery snapshot and record current definitions/ACLs before any later live deployment.

Deploy compatible SQL before application routes that require new RPCs. Roll back application code only to a version compatible with retained security restrictions; never automatically restore public financial/admin access. Retain additive structures on rollback. Reconcile affected operations rather than deleting records or resetting balances. Constraint changes must fail closed on incompatible schema or existing data; resolve conflicts separately, never delete duplicates automatically.

Phase 0 is not complete until actual database role-denial, serialization, concurrency, compensation and payment regression tests pass.

The new request ledger protects duplicate HTTP execution independently of that blocked financial transaction work. Processing records never expire automatically. The existing request ID links the ledger, generation batch and consumption request names; compensation still lacks an operation-linked verified database contract. Existing completed legacy replay records remain readable. Browser retry IDs survive retries while the page remains mounted, not a reload; clients must retain the same ID across uncertain outcomes.
