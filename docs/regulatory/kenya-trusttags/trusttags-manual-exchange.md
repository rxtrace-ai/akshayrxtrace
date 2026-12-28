# TrustTags manual file exchange

RxTrace supports file exchange with TrustTags. It does not claim or attempt a live TrustTags API submission.

## Export and upload

1. Open **Dashboard → Kenya / TrustTags Exchange**.
2. Select a SKU and batch. Choose a shipment when the screen requires one for your role.
3. Select **Validate hierarchy**. Resolve row errors before generating an export.
4. Generate a TrustTags CSV, EPCIS 2.0 JSON-LD, EPCIS 1.2 XML, or reconciliation CSV. Each generated file receives a manifest, SHA-256 checksum, adapter version, request ID, and created-by record.
5. Download the TrustTags CSV and upload it manually in the TrustTags portal.
6. Use **Mark uploaded** and **Response pending** to record the manual handoff in RxTrace history.

## Import and commit a response

1. Choose **Upload response for** the matching TrustTags CSV export.
2. Select the response CSV. RxTrace checks its columns and export version, then classifies each row as accepted, rejected, duplicate, or unknown.
3. Review the row results and reasons. Correct the response file or its source selection if needed.
4. Select **Confirm and save results**. RxTrace records the reconciliation rows, commit time, source file, source export, and request ID. The source export status becomes accepted, rejected, or partially accepted based on the results.
5. Use **Download report** to save the reconciliation CSV.

Validation and import failures can be retried with a new request ID. Replaying the same request ID and same content returns the existing result; using it with different content is rejected.
