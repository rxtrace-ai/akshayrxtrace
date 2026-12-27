# Phase 3 provider and print integration status

## TrustTags

The company scoped CSV receipt workflow is available at `/dashboard/code-generation/unit/receive`. It checks the selected SKU Master product, GTIN and batch, imports accepted serials through the existing company scoped ERP unit ingestion API, reports accepted, rejected and duplicate results, and provides a reconciliation CSV. The import uses the existing idempotent ERP import-session ledger. Live submission remains **Awaiting provider API approval**. Configured endpoint metadata and credentials do not imply the wire protocol has been approved or tested.

The provider-neutral seam is `SerialProviderAdapter.receiveSerials` in `lib/integrations/providerAdapter.ts`. Before a live adapter can be implemented, TrustTags must provide:

1. Approved sandbox and production base URLs and the exact HTTP method/path for serial receipt.
2. Authentication scheme, credential provisioning and rotation requirements, and any request-signing rules.
3. Exact request fields and examples for company/product identifiers, SKU, GTIN, batch, quantity, serial list, country profile, and request/idempotency ID.
4. Exact response schema and meanings for accepted, rejected, duplicate, pending, and partial results, including row-level error codes.
5. Idempotency retention and replay semantics, maximum request size, rate limits, timeout guidance, and retry rules.
6. Whether receipt is synchronous or requires status polling/webhooks; if callbacks exist, their signature and replay-protection contract.
7. Sandbox credentials and test scenarios covering valid, duplicate, rejected, partial and retry outcomes.

No live endpoint is inferred from the endpoint URL setting. Once these inputs are approved, implement the adapter behind `SerialProviderAdapter` and add contract tests using provider supplied fixtures. The CSV receipt path stays usable meanwhile.

## Android scanner

Native Android scanner behavior is pending because the Android repository is unavailable in this workspace. This Phase 3 work does not change or claim to validate the Android scanner. The existing server API contracts remain the integration boundary. Android follow-up should validate authentication, tenant binding, idempotency-key reuse, offline retry, scan result mapping, and pause/resume behavior against the documented API responses.

## Printer hardware

Print Center generates downloadable PDF, PNG, ZPL, EPL, CSV and TXT files and records manifests/dispositions. No printer SDK or direct CIJ/TIJ control is included. A future hardware adapter must consume the generated manifest/file contract and report a confirmed print result before a manifest can truthfully be marked printed.
