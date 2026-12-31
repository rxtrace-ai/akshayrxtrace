import { describe, expect, it } from 'vitest';
import { canTransitionShipmentPrintStatus, createPalletShippingLabels, invalidPalletProductIds, shipmentDocumentRequestMatches, shipmentManifestCsv, validateShipmentHierarchy, type ShipmentContentSnapshot } from './shipment-documents';

const snapshot: ShipmentContentSnapshot = {
  version: 1,
  shipment: { id: 'shipment-1', number: 'RX-20270118-000001', date: '2027-01-18', invoiceReference: 'INV-8', orderReference: 'PO-7', status: 'draft' },
  company: { id: 'company-1', name: 'RxTrace Co' },
  sender: { name: 'RxTrace Co', address: 'Factory Street' },
  receiver: { name: 'Warehouse East', address: 'Dock Road', gln: '1234567890128' },
  origin: { plantId: 'plant-1', plantName: 'Plant 1', lineId: 'line-1', lineName: 'Line A' },
  counts: { pallets: 2, cartons: 2, boxes: 2, units: 3 },
  skuBatches: [
    { skuId: 'sku-a', skuCode: 'SKU-A', skuName: 'Product A', gtin: '09506000134352', batch: 'A-1', mfd: '2027-01-01', expiry: '2028-01-01', units: 2 },
    { skuId: 'sku-b', skuCode: 'SKU-B', skuName: 'Product B', gtin: '09506000134369', batch: 'B-1', mfd: '2027-01-02', expiry: '2028-01-02', units: 1 },
  ],
  pallets: [
    { id: 'pallet-a', sscc: '123456789012345675', sequence: 1, cartons: [{ id: 'carton-a', sscc: '123456789012345682', boxes: [{ id: 'box-a', sscc: '123456789012345699', unitIds: ['u1', 'u2'] }] }], counts: { cartons: 1, boxes: 1, units: 2 }, skuBatches: [{ skuId: 'sku-a', skuCode: 'SKU-A', skuName: 'Product A', gtin: '09506000134352', batch: 'A-1', mfd: '2027-01-01', expiry: '2028-01-01', units: 2 }] },
    { id: 'pallet-b', sscc: '123456789012345705', sequence: 2, cartons: [{ id: 'carton-b', sscc: '123456789012345712', boxes: [{ id: 'box-b', sscc: '123456789012345729', unitIds: ['u3'] }] }], counts: { cartons: 1, boxes: 1, units: 1 }, skuBatches: [{ skuId: 'sku-b', skuCode: 'SKU-B', skuName: 'Product B', gtin: '09506000134369', batch: 'B-1', mfd: '2027-01-02', expiry: '2028-01-02', units: 1 }] },
  ],
};

describe('shipment content and print integrity', () => {
  it('allows different SKU and lot data across pallets when each pallet is internally consistent', () => {
    const products = new Map([['pallet-a', new Set(['sku:sku-a'])], ['pallet-b', new Set(['sku:sku-b'])]]);
    const lots = new Map([['pallet-a', new Set(['gtin-a|batch-a'])], ['pallet-b', new Set(['gtin-b|batch-b'])]]);
    expect(invalidPalletProductIds(products, lots)).toEqual([]);
    expect(snapshot.skuBatches.map((item) => item.skuCode)).toEqual(['SKU-A', 'SKU-B']);
  });

  it('checks each carton and box instead of accepting totals that hide empty nodes', () => {
    const issues = validateShipmentHierarchy({ palletIds: ['p1'], cartons: [{ id: 'c1', pallet_id: 'p1' }, { id: 'c2', pallet_id: 'p1' }], boxes: [{ id: 'b1', carton_id: 'c1' }, { id: 'b2', carton_id: 'c2' }], units: [{ id: 'u1', box_id: 'b1' }] });
    expect(issues.map((item) => item.code)).toEqual(['box_without_unit']);
    expect(validateShipmentHierarchy({ palletIds: ['p1'], cartons: [{ id: 'c1', pallet_id: 'p1' }], boxes: [], units: [] }).map((item) => item.code)).toEqual(['carton_without_box']);
  });

  it('renders one original SSCC label per pallet with its full shipment sequence', () => {
    const labels = createPalletShippingLabels(snapshot);
    expect(labels.map((label) => label.payload)).toEqual(['(00)123456789012345675', '(00)123456789012345705']);
    expect(labels[1].displayText).toContain('Pallet 2 of 2');
    expect(createPalletShippingLabels(snapshot, ['pallet-b']).map((label) => label.id)).toEqual(['pallet-b']);
  });

  it('exports both SKU rows and all pallet SSCCs in the CSV manifest', () => {
    const csv = shipmentManifestCsv(snapshot);
    expect(csv).toContain('SKU-A'); expect(csv).toContain('SKU-B');
    expect(csv).toContain('123456789012345675'); expect(csv).toContain('123456789012345705');
    expect(csv).toContain('INV-8'); expect(csv).toContain('Dock Road');
  });

  it('treats a matching document request as an idempotent replay and conflicts on changed references', () => {
    const existing = { shipment_id: 'shipment-1', document_kind: 'pallet_shipping_labels', shipment_document_version: 1, format: 'pdf', item_count: 2, checksum_sha256: 'a'.repeat(64), reprint_reason: null, label_references: ['pallet-a', 'pallet-b'], identifier_references: ['123456789012345675', '123456789012345705'] };
    const requested = { shipmentId: 'shipment-1', documentKind: 'pallet_shipping_labels', version: 1, format: 'pdf', itemCount: 2, checksum: 'a'.repeat(64), reprintReason: null, labelReferences: ['pallet-a', 'pallet-b'], identifierReferences: ['123456789012345675', '123456789012345705'] };
    expect(shipmentDocumentRequestMatches(existing, requested)).toBe(true);
    expect(shipmentDocumentRequestMatches(existing, { ...requested, identifierReferences: ['replacement-sscc', '123456789012345705'] })).toBe(false);
  });

  it('accepts failed printer outcomes and reprint retries from valid audit states', () => {
    expect(canTransitionShipmentPrintStatus('generated', 'failed')).toBe(true);
    expect(canTransitionShipmentPrintStatus('failed', 'queued')).toBe(true);
    expect(canTransitionShipmentPrintStatus('reprinted', 'sent_to_printer')).toBe(true);
    expect(canTransitionShipmentPrintStatus('printed', 'queued')).toBe(false);
  });
});
