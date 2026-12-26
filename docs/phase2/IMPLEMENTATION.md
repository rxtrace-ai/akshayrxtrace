# RxTrace Phase 2 implementation status

Phase 2 extends the existing Phase 1 company-scoped APIs and physical aggregation records. It does not represent TrustTags or PPB approval.

## Implemented in this repository

- Added a provider-neutral `SerialProviderAdapter` and TrustTags adapter contract. Since the repository contains no official TrustTags API contract or approved sandbox details, the adapter deliberately returns `not_connected` with “Awaiting provider API approval.” It performs no vendor network request.
- Added `POST /api/integrations/trusttags/serials/receive`. It validates the company-owned SKU Master row, linked batch, GTIN and quantity; records the request ID, request hash, payload, status, timestamps and safe error details in `regulatory_transactions`; and returns same-payload idempotent replays. It never reads provider credentials into the response. CSV receipt continues through the existing ERP unit-ingestion API.
- Added tenant-scoped shipment listing, available-pallet listing, shipment creation, dispatch and receiving APIs. Creation requires complete unit → box → carton → pallet content and company-owned pallets. Database uniqueness prevents one pallet from being concurrently assigned to multiple unreleased shipments. Receipt releases pallet assignment for later shipment use.
- Added `transition_shipment_with_event`, a `SECURITY DEFINER` function with fixed search path, executable only by `service_role`. It atomically updates dispatch/receipt status and inserts the matching traceability event. The authenticated API resolves company membership, checks plant access, and supplies the company scope.
- Added EPCIS 2 JSON-LD commissioning and aggregation event construction and shipment shipping/receiving event export. JSON includes event validation and omitted-record errors; CSV provides an event reconciliation download.
- Added a Shipments page to the existing dashboard navigation.
- Added focused EPCIS, provider-adapter, hierarchy and migration-permission test coverage.

## Migration order and rollout

Apply existing Phase 0, Phase 1 and operation-recovery migrations in their timestamp order. Apply `supabase/migrations/20261229010000_phase2_shipments_trace_events.sql` after `20261228010000_generation_operation_recovery_lease.sql`. Review the staging schema and applied migration history first. This repository work did not apply migrations to staging or production and did not deploy to Vercel.

The migration adds `shipments`, `shipment_pallets`, and `traceability_events`, tenant-scoped foreign keys, indexes and RLS. It adds the atomic shipment transition function. It does not alter existing billing, quota, authentication, ERP ingestion, unit generation, or handset activation contracts.

## External and operational limits

- TrustTags serial retrieval and regulatory submissions remain mock/not-connected until the vendor supplies an approved contract and sandbox. Do not enable production traffic from this code alone.
- No Android/Kotlin scanner source repository was available in this workspace. Existing handset activation and scan APIs were not changed; native offline queue behavior was not implemented or validated here.
- The work does not establish PPB compliance. It adds trace events and shipment export only. External regulatory acceptance has not been tested.
- Live Supabase, Vercel deployment, staging data, production records and credentials were not accessed.

## Validation

- `npm run build`: passed on the final application tree. Next reported existing OpenTelemetry dynamic-dependency warnings and stale Browserslist data.
- `npm run lint`: passed on the final tree with no lint errors. Next reported that `next lint` is deprecated.
- `npx tsc --noEmit --incremental false`: passed on the final tree.
- Direct isolated PGlite execution of the Phase 2 migration passed against a `pallets` table with only `PRIMARY KEY (id)`. It confirmed the FK definition is `FOREIGN KEY (pallet_id) REFERENCES pallets(id) ON DELETE RESTRICT` and the active-pallet uniqueness index is present.
- Vitest could not load `vitest.config.ts` in the current workspace runtime. esbuild failed with `Cannot read directory "..": Access is denied`; no test files ran. The dedicated compatibility test is in `tests/phase0/phase2-migration-compatibility.test.ts`. Rerun the full suite and this test in CI or a workspace runtime with parent-directory traversal available.
