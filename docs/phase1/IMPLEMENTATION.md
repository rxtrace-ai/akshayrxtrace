# RxTrace Phase 1 implementation

Phase 1 adds a universal GS1 serialization helper, a configurable Kenya profile, physical aggregation sessions, TrustTags payload preparation, print manifests and label disposition records. Existing quota, ERP ingestion, SSCC allocation and scanner activation flows remain the source of truth for their current behavior.

## Current integration limits

- The Kenya profile is an application validation configuration. It is not a regulatory approval or compliance determination. Product registration and manufacturing-site identifier requirements are configurable per company.
- TrustTags is not connected to a live API. No official developer contract or sandbox is configured in this repository. The connector validates and records aggregation payloads with `not_connected` status; it does not send requests to a vendor endpoint. Vendor field names, authentication, retries and response codes must be verified against official documentation before enabling live traffic.
- Direct CIJ/TIJ connectivity is not implemented because no printer model or protocol has been selected. Unit and SSCC workflows continue to export PDF/PNG/ZPL/EPL in the browser; CSV serial export and print manifests are available.
- Android handset activation and scanner authentication/API contracts were left intact. Aggregation scan and completion endpoints accept the existing handset device token. Since current handset activation has no plant assignment field, device-token scans are restricted to company-wide sessions; plant-scoped sessions require an assigned owner/operator session. Native Android source/build and device synchronization tests are not present in this repository.

## Server configuration

`INTEGRATION_CREDENTIALS_KEY` is required only when storing a new provider credential. Supply a random 32-byte key encoded as base64, for example from `openssl rand -base64 32`, through a server-only secret manager. Never expose this variable with a `NEXT_PUBLIC_` prefix or commit a real value. The database stores AES-256-GCM ciphertext; the server returns only a boolean credential-present flag.

The UI currently saves TrustTags endpoint and credential metadata but does not call the endpoint. It forces `protocol_confirmed=false`. A future vendor-validation change must implement the documented wire contract, outbound host controls, request signing, timeout/retry policy, credential rotation, and a test against the vendor sandbox before enabling submissions.

## Schema and API

Forward migration: `supabase/migrations/20261227010000_phase1_manufacturing_and_regulatory.sql`.

New tenant tables: `company_compliance_profiles`, `regulatory_integrations`, `regulatory_transactions`, `aggregation_sessions`, `aggregation_scan_events`, `print_manifests`, and `label_dispositions`. Direct `anon` and `authenticated` table access is revoked; authenticated API handlers resolve membership and use the service role with an explicit company filter. Provider credentials are encrypted before persistence.

New API paths:

- `GET/PUT /api/integrations/regulatory` — owner-only provider and Kenya profile configuration.
- `GET/POST /api/regulatory/submissions` — tenant-scoped submission history and idempotent offline/mock payload record; request-ID reuse with a changed payload is rejected.
- `GET/POST /api/aggregation/sessions` — tenant and plant checked scan sessions.
- `POST /api/aggregation/sessions/:sessionId/scans` — idempotent scan event validation and history.
- `POST /api/aggregation/sessions/:sessionId/complete` — reconcile accepted scans through the guarded Phase 0 aggregation RPC.
- `GET/POST /api/print/manifests` and `GET/POST /api/print/dispositions` — print and label exception history.
- `GET /api/print/labels?serial=...` — tenant-scoped stored label lookup for reprinting the same payload.

External serial CSV import reuses `/api/erp/ingest/unit`, preserving the existing ERP mode, quota, import ledger, duplicate, audit and company checks. CSV columns required by the new screen are `sku_code`, `gtin`, `batch`, `expiry_date`, and `serial_number`; `mfd` and `mrp` remain optional.

## Validation run

- Full Vitest suite: 53 files / 221 tests passed.
- Phase 1 core: GS1 dates/GTIN/FNC1, SSCC check digit, duplicate imported serials, Kenya profile requirements, TrustTags mock status, and packaging scan rules.
- PGlite compatibility test applies the forward migration against the supplied synthetic Phase 0 catalog fixture and checks server-only table permissions, RLS, accepted-scan uniqueness and company/session referential integrity.
- TypeScript: `npx tsc --noEmit --incremental false` passed.
- Lint: `npm run lint` passed with no warnings or errors (Next.js reports that `next lint` is deprecated).
- No staging database or production database was contacted. No migration was applied to Supabase and no deployment was performed.

## Safe rollout notes

Inspect the target staging schema and migration history before applying the forward migration. Apply only if the exact migration is not already present. Back up the staging database and test owner/member roles, plant assignment restrictions, parallel duplicate scans, aggregation retry after timeout, encryption key availability, integration configuration, and label dispositions. Do not enable a TrustTags production mode based on this mock connector. Production rollout requires a separate approved change after staging and vendor verification.
