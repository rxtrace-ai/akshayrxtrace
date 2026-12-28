# Troubleshooting

| Message or symptom | What to check |
| --- | --- |
| Invalid GTIN | Check the product master GTIN and its GS1 check digit. |
| Missing product registration ID | Set the default in the Kenya profile or add the ID to the unit generation batch metadata. |
| Invalid manufacturing or expiry date | Use a real `YYYY-MM-DD` date and ensure expiry is after manufacture. |
| Incomplete Unit → Box → Carton → Pallet | Finish aggregation in the existing packaging workflow and validate again. |
| Mixed pallet data | Confirm all units under that pallet share SKU, GTIN, batch, and expiry. |
| Duplicate serial or SSCC | Find duplicate identifiers in the selected hierarchy and correct the source records. |
| Shipment not available | Confirm the shipment belongs to the company and its plant/line is assigned to the signed-in user. |
| Missing response columns | Include an identifier, `sku`, `batch`, `packaging_level`, `status`, and `file_version` header. |
| Unknown response row | Compare its identifier to the source TrustTags CSV and verify the response file version. |
| Duplicate import | The same response file checksum has already been previewed. Open its existing import history instead of uploading the same file again. |
| Request ID conflict | Use a fresh request ID after a confirmed failure. Keep the same ID only when the browser lost the response and the outcome is uncertain. |
| Download works but file is absent | Check the browser's download policy and the manifest download history. Downloads are recorded server-side. |

For support, provide the export/import ID, request ID, source file name, and checksum. Do not send TrustTags credentials in a support message.
