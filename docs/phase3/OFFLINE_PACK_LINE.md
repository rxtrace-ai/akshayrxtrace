# Phase 3.1 Offline Pack-Line Foundation

The web offline pack-line is a local-first scanning and aggregation workflow. Open `/offline-pack-line` while signed in and online once so the page shell and current company master data can be cached. The page stores its company-scoped cache and event queue in IndexedDB. It stores no service-role key or regulatory integration credential.

## Event flow

Each local session and scan receives a UUID before sync. The operator may select a cached SKU/batch; local and server checks verify the selected product, batch, and cached GTIN. The browser queues a session-start event, ordered scan events, and a session-close event. `POST /api/offline/sync` accepts up to 50 events and processes them in order. It uses the existing aggregation session and scan routes, including their company checks, per-scan idempotency key, duplicate prevention, and reconciliation RPC. A close event invokes the existing session completion path. A server event is shown as synced only after that path returns a confirmed result. A retry reuses the original event ID and payload.

Shipment dispatch and receiving events can also be queued from the cached shipment list. They are rechecked against the current shipment state on the server and pass through the existing shipment transition function. A stale status or missing shipment remains a visible conflict.

## Cache and limitations

`GET /api/offline/bootstrap` returns only the authenticated company’s active plants, SKU/batch data, unit serials, packaging SSCCs, current hierarchy, and recent shipments. The current response is bounded (5,000 SKU/batch rows, 10,000 units, 5,000 of each packaging level, 20,000 hierarchy rows, and 500 shipments). This foundation does not claim complete local inventory when a limit is reached; users should refresh and check their dataset size before running a line offline. Offline validation only accepts codes in the local cache. Server validation remains authoritative.

The service worker caches only the static offline page shell and same-origin Next.js JavaScript/CSS assets. It does not cache API responses, authenticated dashboard pages, or request credentials. If the shell was not opened online and cached first, a fresh browser load may remain unavailable offline; an already-open page can continue using its durable IndexedDB queue.

Browser offline operations support aggregation and shipment transition events. Android handset tokens work with the offline sync status and aggregation scan paths through the existing `phase1ScanContext` authentication contract. Shipment transition APIs currently use the existing cookie-authenticated shipment route, so Android shipment events require the handset API contract to be extended before they are enabled. The Android scanner source repository was not present in this workspace; no Android code was changed.

Conflicts are retained and visible. “Check/retry same event” sends the same ID again; it does not rewrite a conflict or bypass server validation. The operator can correct the scan by entering a new scan event. Pending events can be exported as CSV for recovery.

## Migration and deployment

1. Review `supabase/migrations/20261230010000_phase3_offline_packline_sync.sql` against the staging schema and applied migration history.
2. Apply this single forward migration to staging. It adds the nullable offline-session correlation key and a service-role-only sync audit table. It does not change labels, quota usage, or generation operations.
3. Deploy the web application to a staging Vercel environment with the same Supabase project as the migration.
4. Test online cache bootstrap, browser offline mode, reload after warming the shell, duplicate/retry behavior, session reconciliation, shipment transition conflicts, and tenant isolation using two test companies.
5. Deploy the application and migration to production only through the organization’s normal reviewed release process. This implementation did not apply a migration or deploy any environment.

## Android integration contract

- Authenticate with the existing bearer handset token accepted by `phase1ScanContext`.
- Fetch `/api/offline/sync?event_id=<id>` for tenant-scoped server status (up to 100 event IDs).
- POST `{ events: [{ event_id, local_session_id, type, entity_id, plant_id, occurred_at, payload }] }` to `/api/offline/sync`, with 1–50 ordered events per request.
- Keep `event_id` and the exact payload for retries. A changed payload under an existing ID is a conflict.
- Response items include `event_id`, `status` (`synced`, `failed`, or `conflict`), and the confirmed server response when available.
- Sync only after authentication succeeds. Do not send Supabase service-role credentials from a handset.
