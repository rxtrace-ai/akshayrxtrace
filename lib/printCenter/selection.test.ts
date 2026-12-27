import { describe, expect, it } from 'vitest';
import { createPrintManifestSelection, createReprintLabel, filterAcceptedUnitLabels, filterBatchesBySku, validateGeneratedLabel, validatePrintSelection, type PrintBatchOption } from './selection';

const batches: PrintBatchOption[] = [
  { companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-A', availableByLevel: { unit: 12, box: 4, carton: 2, pallet: 1 } },
  { companyId: 'company-a', skuCode: 'RX-02', batch: 'LOT-A', availableByLevel: { unit: 5, box: 1, carton: 0, pallet: 0 } },
  { companyId: 'company-b', skuCode: 'RX-01', batch: 'LOT-A', availableByLevel: { unit: 99, box: 9, carton: 9, pallet: 9 } },
];

describe('Print Center SKU and batch selection', () => {
  it('filters available batches by the selected SKU', () => {
    expect(filterBatchesBySku(batches, 'rx-01').map((item) => item.batch)).toEqual(['LOT-A', 'LOT-A']);
  });
  it('rejects an invalid SKU and batch combination', () => {
    expect(validatePrintSelection({ companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-B', level: 'unit', quantity: 1, batches }).ok).toBe(false);
  });
  it('rejects a quantity above accepted labels', () => {
    expect(validatePrintSelection({ companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-A', level: 'unit', quantity: 13, batches }).ok).toBe(false);
  });
  it('validates packaging-level selection and accepted quantity', () => {
    expect(validatePrintSelection({ companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-A', level: 'carton', quantity: 2, batches })).toMatchObject({ ok: true, available: 2 });
    expect(validatePrintSelection({ companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-A', level: 'crate', quantity: 1, batches }).ok).toBe(false);
  });
  it('creates manifest metadata from the selected product and quantity', () => {
    expect(createPrintManifestSelection({ skuCode: 'rx-01', batch: 'LOT-A', level: 'box', quantity: 3, generationBatchIds: ['g1', 'g1', 'g2'] })).toEqual({ sku_code_snapshot: 'RX-01', product_batch_snapshot: 'LOT-A', packaging_level: 'box', item_count: 3, generation_batch_ids: ['g1', 'g2'] });
  });
  it('keeps the original serial and payload for a reprint', () => {
    expect(createReprintLabel({ id: 'label-1', serial: 'ORIGINAL-1', payload: 'GS1-PAYLOAD' })).toEqual({ id: 'label-1', serial: 'ORIGINAL-1', payload: 'GS1-PAYLOAD' });
  });
  it('does not expose another tenant batch during selection', () => {
    expect(validatePrintSelection({ companyId: 'company-a', skuCode: 'RX-01', batch: 'LOT-A', level: 'unit', quantity: 12, batches })).toMatchObject({ ok: true, available: 12 });
    expect(validatePrintSelection({ companyId: 'company-c', skuCode: 'RX-01', batch: 'LOT-A', level: 'unit', quantity: 1, batches }).ok).toBe(false);
  });
  it('makes the SKU selector values independent from batch values', () => {
    const selectedSku = 'RX-02';
    expect(filterBatchesBySku(batches, selectedSku).every((item) => item.skuCode === selectedSku)).toBe(true);
  });
  it('accepts unit GS1 payloads only for the existing serial and DataMatrix path', () => {
    expect(validateGeneratedLabel({ level:'unit', payload:'01012345678901281727123110LOT-A\u001d21SERIAL-1', serial:'SERIAL-1' })).toMatchObject({ ok:true, codeType:'DATAMATRIX' });
    expect(validateGeneratedLabel({ level:'unit', payload:'QR-SERIAL-1', serial:'SERIAL-1' }).ok).toBe(false);
  });
  it('accepts SSCC AI 00 only with the existing 18 digit SSCC', () => {
    expect(validateGeneratedLabel({ level:'pallet', payload:'(00)123456789012345675', serial:'123456789012345675' })).toMatchObject({ ok:true, codeType:'GS1_128' });
    expect(validateGeneratedLabel({ level:'box', payload:'0101234567890128', serial:'SERIAL-1' }).ok).toBe(false);
  });
  it('excludes the latest damaged, rejected, or voided unit disposition from printable quantity', () => {
    const units=[{id:'u1'},{id:'u2'},{id:'u3'}];
    const latest=[{label_unit_id:'u1',disposition:'damaged'},{label_unit_id:'u2',disposition:'reprint_requested'},{label_unit_id:'u3',disposition:'voided'}];
    expect(filterAcceptedUnitLabels(units,latest).map((item)=>item.id)).toEqual(['u2']);
  });
});
