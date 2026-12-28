# Kenya adapter

The Kenya adapter validates RxTrace records for file exchange. It does not certify regulatory compliance or submit data to an external portal.

## Data required for export

- A numeric GS1 GTIN with a valid check digit, normalized to GTIN-14.
- Product registration ID from the company Kenya profile or the unit generation batch metadata.
- Batch/lot, manufacturing date, and expiry date. Dates must be real `YYYY-MM-DD` dates, and expiry must not precede manufacture.
- One unique serial for every unit.
- A valid 18 digit GS1 SSCC at box, carton, and pallet level.
- A complete Unit → Box → Carton → Pallet relationship for each exported unit.
- One SKU, GTIN, batch, and expiry value per pallet.

The exchange page reports invalid fields by row. A failed validation does not reserve the SKU or batch. Correct the source record or aggregation and validate again.

## Serial source and traceability

The adapter exports the serialized units already stored in `labels_units`. It never generates or substitutes a serial during export. Existing unit generation and aggregation screens remain responsible for creating and aggregating codes. Duplicate company/GTIN/batch serials are rejected by the existing database uniqueness rule and by export validation.

## Access

Company Admins may configure the profile and export company data. Plant Managers must choose a shipment from an assigned plant. Line Supervisors must choose a shipment from an assigned production line. Auditors can view and download history. Server requests use the authenticated company ID and repeat the plant/line checks before reading a shipment export.
