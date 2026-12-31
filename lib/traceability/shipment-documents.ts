import { buildSsccElementString } from '@/lib/gs1/universal';

export type ShipmentSkuBatch = {
  skuId: string | null;
  skuCode: string | null;
  skuName: string | null;
  gtin: string;
  batch: string;
  mfd: string | null;
  expiry: string;
  units: number;
};

export type ShipmentSnapshotPallet = {
  id: string;
  sscc: string;
  sequence: number;
  cartons: Array<{
    id: string;
    sscc: string;
    boxes: Array<{ id: string; sscc: string; unitIds: string[] }>;
  }>;
  counts: { cartons: number; boxes: number; units: number };
  skuBatches: ShipmentSkuBatch[];
};

export type ShipmentContentSnapshot = {
  version: 1;
  shipment: {
    id?: string;
    number: string;
    date: string;
    invoiceReference: string | null;
    orderReference: string | null;
    status?: string;
  };
  company: { id: string; name: string };
  sender: { name: string; address: string };
  receiver: { name: string; address: string; gln: string | null };
  origin: { plantId: string; plantName: string; lineId: string; lineName: string };
  counts: { pallets: number; cartons: number; boxes: number; units: number };
  skuBatches: ShipmentSkuBatch[];
  pallets: ShipmentSnapshotPallet[];
};

export type ShipmentHierarchyIssue = { code: string; message: string; palletId: string; cartonId?: string; boxId?: string };

export function validateShipmentHierarchy(input: {
  palletIds: string[];
  cartons: Array<{ id: string; pallet_id: string }>;
  boxes: Array<{ id: string; carton_id: string }>;
  units: Array<{ id: string; box_id: string }>;
}) {
  const issues: ShipmentHierarchyIssue[] = [];
  const cartonsByPallet = new Map<string, typeof input.cartons>();
  const boxesByCarton = new Map<string, typeof input.boxes>();
  const unitsByBox = new Map<string, typeof input.units>();
  for (const carton of input.cartons) cartonsByPallet.set(carton.pallet_id, [...(cartonsByPallet.get(carton.pallet_id) || []), carton]);
  for (const box of input.boxes) boxesByCarton.set(box.carton_id, [...(boxesByCarton.get(box.carton_id) || []), box]);
  for (const unit of input.units) unitsByBox.set(unit.box_id, [...(unitsByBox.get(unit.box_id) || []), unit]);
  for (const palletId of input.palletIds) {
    const cartons = cartonsByPallet.get(palletId) || [];
    if (!cartons.length) issues.push({ code: 'pallet_without_carton', message: 'Pallet has no carton.', palletId });
    for (const carton of cartons) {
      const boxes = boxesByCarton.get(carton.id) || [];
      if (!boxes.length) issues.push({ code: 'carton_without_box', message: 'A carton has no box.', palletId, cartonId: carton.id });
      for (const box of boxes) if (!(unitsByBox.get(box.id) || []).length) {
        issues.push({ code: 'box_without_unit', message: 'A box has no unit.', palletId, cartonId: carton.id, boxId: box.id });
      }
    }
  }
  return issues;
}

export function shipmentProductIdentityKey(item: { unit_sku_master_id?: string | null; sku_id?: string | null }) {
  return item.unit_sku_master_id ? `master:${item.unit_sku_master_id}` : item.sku_id ? `sku:${item.sku_id}` : 'unlinked';
}

export function shipmentLotIdentityKey(item: { gtin?: string | null; batch?: string | null; mfd?: string | null; expiry?: string | null }) {
  return `${item.gtin || ''}|${item.batch || ''}|${item.mfd || ''}|${item.expiry || ''}`;
}

export function invalidPalletProductIds(productKeys: ReadonlyMap<string, ReadonlySet<string>>, lotKeys: ReadonlyMap<string, ReadonlySet<string>>) {
  return [...productKeys.entries()].filter(([palletId, products]) => products.has('unlinked') || products.size !== 1 || (lotKeys.get(palletId)?.size || 0) !== 1).map(([palletId]) => palletId);
}

export function shipmentDocumentRequestMatches(existing: {
  shipment_id: string; document_kind: string; shipment_document_version: number; format: string; item_count: number;
  checksum_sha256: string | null; reprint_reason: string | null; label_references?: string[] | null; identifier_references?: string[] | null;
}, requested: {
  shipmentId: string; documentKind: string; version: number; format: string; itemCount: number;
  checksum: string | null; reprintReason: string | null; labelReferences: string[]; identifierReferences: string[];
}) {
  return existing.shipment_id === requested.shipmentId && existing.document_kind === requested.documentKind && Number(existing.shipment_document_version) === requested.version && existing.format === requested.format && existing.item_count === requested.itemCount && existing.checksum_sha256 === requested.checksum && (existing.reprint_reason || null) === requested.reprintReason && JSON.stringify(existing.label_references || []) === JSON.stringify(requested.labelReferences) && JSON.stringify(existing.identifier_references || []) === JSON.stringify(requested.identifierReferences);
}

export function canTransitionShipmentPrintStatus(current: string, next: string) {
  const allowed: Record<string, string[]> = {
    queued: ['generated', 'reprinted', 'failed'],
    sent_to_printer: ['generated', 'reprinted', 'failed', 'queued'],
    printed: ['generated', 'reprinted', 'sent_to_printer', 'queued'],
    failed: ['generated', 'reprinted', 'sent_to_printer', 'queued'],
  };
  return Boolean(allowed[next]?.includes(current));
}

export function createPalletShippingLabels(snapshot: ShipmentContentSnapshot, selectedPalletIds?: string[]) {
  const selected = selectedPalletIds ? new Set(selectedPalletIds) : null;
  return snapshot.pallets.filter((pallet) => !selected || selected.has(pallet.id)).map((pallet) => {
    const gs1Payload = buildSsccElementString(pallet.sscc);
    return {
      id: pallet.id,
      payload: `(${gs1Payload.slice(0, 2)})${gs1Payload.slice(2)}`,
      codeType: 'GS1_128' as const,
      displayText: [
        `Shipment ${snapshot.shipment.number}`,
        `Sender ${snapshot.sender.name}`,
        `Receiver ${snapshot.receiver.name}`,
        snapshot.receiver.address,
        `Pallet ${pallet.sequence} of ${snapshot.counts.pallets}`,
        `SSCC ${pallet.sscc}`,
      ].filter(Boolean).join('\n'),
      metadata: { shipmentId: snapshot.shipment.id || '', shipmentNumber: snapshot.shipment.number, palletId: pallet.id, sscc: pallet.sscc, sequence: pallet.sequence, totalPallets: snapshot.counts.pallets },
    };
  });
}

function csv(value: unknown) { return `"${String(value ?? '').replaceAll('"', '""')}"`; }

export function shipmentManifestCsv(snapshot: ShipmentContentSnapshot) {
  const rows: unknown[][] = [
    ['record_type', 'shipment_number', 'shipment_date', 'sender', 'sender_address', 'receiver', 'destination_address', 'destination_gln', 'invoice_reference', 'order_reference', 'pallet_count', 'carton_count', 'box_count', 'unit_count', 'sku_code', 'sku_name', 'gtin', 'batch', 'mfd', 'expiry', 'sku_unit_count', 'pallet_sequence', 'pallet_sscc'],
  ];
  const summaries = snapshot.skuBatches.length ? snapshot.skuBatches : [{ skuId: null, skuCode: null, skuName: null, gtin: '', batch: '', mfd: null, expiry: '', units: 0 }];
  for (const item of summaries) rows.push([
    'summary', snapshot.shipment.number, snapshot.shipment.date, snapshot.sender.name, snapshot.sender.address,
    snapshot.receiver.name, snapshot.receiver.address, snapshot.receiver.gln, snapshot.shipment.invoiceReference,
    snapshot.shipment.orderReference, snapshot.counts.pallets, snapshot.counts.cartons, snapshot.counts.boxes,
    snapshot.counts.units, item.skuCode, item.skuName, item.gtin, item.batch, item.mfd, item.expiry, item.units, '', '',
  ]);
  for (const pallet of snapshot.pallets) rows.push([
    'pallet', snapshot.shipment.number, snapshot.shipment.date, snapshot.sender.name, snapshot.sender.address,
    snapshot.receiver.name, snapshot.receiver.address, snapshot.receiver.gln, snapshot.shipment.invoiceReference,
    snapshot.shipment.orderReference, snapshot.counts.pallets, snapshot.counts.cartons, snapshot.counts.boxes,
    snapshot.counts.units, '', '', '', '', '', '', '', pallet.sequence, pallet.sscc,
  ]);
  return rows.map((row) => row.map(csv).join(',')).join('\r\n');
}
