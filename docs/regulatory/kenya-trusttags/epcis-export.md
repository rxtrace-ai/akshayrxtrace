# EPCIS exports

The Kenya / TrustTags Exchange page can create EPCIS 2.0 JSON-LD and EPCIS 1.2 XML files from existing RxTrace units and hierarchy.

## Event coverage

- Commissioning events represent serialized units already in RxTrace.
- Aggregation events represent unit-to-box, box-to-carton, and carton-to-pallet links.
- Shipment shipping/receiving events are included when matching traceability events exist for the selected shipment.
- Event data carries batch, expiry, manufacturing date, product registration, shipment reference, read point, business location, and RxTrace audit context when the source records contain them.

The exporter does not invent missing plant GLNs or receiving events. Kenya hierarchy validation runs before both EPCIS formats are created. Each EPCIS file is stored with its own checksum and event count. EPCIS 2.0 uses the GS1 EPCIS JSON-LD context. EPCIS 1.2 output is XML with the EPCIS 1.2 namespace and event structures.

## Limitations

Data not stored in the selected source records cannot be added to the export. For example, a shipment without a recorded receiving event has no receiving event in EPCIS output. The TrustTags API is not used.
