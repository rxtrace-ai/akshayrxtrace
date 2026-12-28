# User workflow and screen guide

The **Kenya / TrustTags Exchange** page contains six cards in order:

1. **Select data**: Kenya and TrustTags are fixed. Select a shipment when required, then select a SKU and batch. GTIN, expiry, product registration, and available quantity appear beside the selectors.
2. **Validation summary**: shows unit, box, carton, and pallet counts, duplicate count, and row-level errors. A validation error CSV is downloaded when the server returns errors.
3. **Generate files**: separate buttons generate each format. **Download all files as ZIP** generates all four files and packages them with a checksums CSV. Each file appears with its version, row/event count, checksum, request ID, and download action.
4. **Manual TrustTags upload**: gives the portal upload steps and explicitly identifies that upload as manual.
5. **Import response**: attach a response to its source TrustTags CSV, inspect counts and rows, then confirm before recording the result.
6. **Export and import history**: filters export history by text, status, format, SKU, batch, shipment, creator, and date. Each export has details, audit events, download history, status actions, and a file download. Import history has paged rows and a report download.

Company Admins also see the versioned TrustTags CSV header mapping editor. Other users see only controls permitted by their role and assigned plant/line scope.
