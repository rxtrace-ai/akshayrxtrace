# CSV mapping

## RxTrace TrustTags export columns

Each generated TrustTags CSV contains one row per unit, box, carton, and pallet. Parent relationships are expressed by SSCC. Packaging records are emitted once per unique container.

| Field | Default header | Meaning |
| --- | --- | --- |
| Product | `product` | SKU name or SKU code |
| GTIN | `gtin` | Numeric GS1 product identifier |
| Batch | `batch` | Product lot or batch |
| Expiry | `expiry` | Expiry date in `YYYY-MM-DD` |
| Serial | `serial` | Unit serial; blank for packaging containers |
| SSCC | `sscc` | Container SSCC; blank on unit rows |
| Packaging level | `packaging_level` | `unit`, `box`, `carton`, or `pallet` |
| Product registration ID | `product_registration_id` | Kenya product registration reference |
| Parent SSCC | `parent_sscc` | Parent container SSCC; blank for pallet rows |
| Shipment reference | `shipment_reference` | Shipment number, when selected |
| Export version | `export_version` | Kenya adapter and file profile version |

Company Admins can change the export header mapping in the exchange screen. Header names must be unique and use letters, digits, spaces, underscores, or hyphens. The chosen mapping is copied into the manifest so import matching uses the original headers.

## Response CSV columns

The response file must include a `record_id`, `serial`, or `sscc` column, plus `sku`, `batch`, `packaging_level`, `status`, and `file_version`. Optional columns include `parent_sscc`, `rejection_code`, `rejection_message`, and `request_id`.

`file_version` must equal the adapter/file-profile version from the source export. If `request_id` is present, it must match the source export request ID. Status values `accepted`, `ok`, and `success` count as accepted; `rejected`, `failed`, and `error` count as rejected. Other values are retained as unknown.
