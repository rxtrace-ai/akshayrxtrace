# Deployment and migration

The file exchange requires migration `20270112010000_kenya_trusttags_file_exchange.sql`. It creates tenant-scoped adapter profiles, CSV mappings, export manifests and content, download/event history, import sessions, and row results. The migration is forward-only and does not recreate or delete source tables.

## Deploy

1. Apply the migration to the target Supabase database before deploying the application build.
2. Ensure the normal server environment has the Supabase URL and service-role key configured. The key is used only by server routes and is never sent to the browser.
3. Deploy the app with Node.js 24 as configured by `package.json`.
4. Open **Kenya / TrustTags Exchange** and verify company SKU/shipment options, then validate a known complete hierarchy and generate each file type.
5. Download a generated file and verify its stored checksum against its manifest. Preview and commit a response CSV with the `file_version` and source export request ID.

This feature does not require TrustTags credentials and does not send live requests to TrustTags. Live TrustTags API submission is not included unless official API documentation, authorization, and credentials are later provided and verified.

## Migration checks

The migration compatibility test builds only the existing companies/shipments prerequisites, applies the migration, and exercises idempotent export creation, checksum/file storage, download audit, import preview/commit, and tenant boundaries. Apply migrations before running the full application tests or build.
