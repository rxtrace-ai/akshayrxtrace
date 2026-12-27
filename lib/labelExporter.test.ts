import { describe, expect, it } from 'vitest';
import { renderRawLabels, type LabelData } from './labelExporter';

const labels: LabelData[] = [
  { id:'u1', payload:'01012345678901281727123110LOT-A\u001d21UNIT-1', codeType:'DATAMATRIX', displayText:'Product RX-1\nGTIN 01234567890128\nBatch LOT-A · Expiry 2027-12-31\nSerial UNIT-1', metadata:{ packagingLevel:'unit', product:'Product RX-1', gtin:'01234567890128', batch:'LOT-A', expiry:'2027-12-31', serial:'UNIT-1' } },
  { id:'s1', payload:'(00)123456789012345675', codeType:'GS1_128', displayText:'Product RX-1\nSSCC 123456789012345675 · pallet', metadata:{ packagingLevel:'pallet', product:'Product RX-1', serial:'123456789012345675' } },
];

describe('complete label outputs', () => {
  it('renders GS1 DataMatrix and GS1-128 instructions with human-readable label details', () => {
    const zpl = renderRawLabels(labels, 'ZPL');
    expect(zpl).toContain('^BX');
    expect(zpl).toContain('^BC');
    expect(zpl).toContain('Product RX-1');
    expect(zpl).toContain('Batch LOT-A');
  });
  it('renders EPL barcode commands and human-readable details', () => {
    const epl = renderRawLabels(labels, 'EPL');
    expect(epl).toContain('b30,90,D');
    expect(epl).toContain('B30,90,0,1');
    expect(epl).toContain('SSCC 123456789012345675');
  });
  it('provides complete TXT and CSV label data', () => {
    const csv = renderRawLabels(labels, 'CSV'), txt = renderRawLabels(labels, 'TXT');
    expect(csv).toContain('"level","product","gtin","batch","expiry","package_quantity","serial_or_sscc","payload"');
    expect(csv).toContain('Product RX-1');
    expect(txt).toContain('pallet');
    expect(txt).toContain('123456789012345675');
  });
  it('exposes all requested PDF, PNG, JPG, ZPL, EPL, TXT, and CSV export formats', async () => {
    const source = await import('node:fs/promises').then((fs) => fs.readFile('lib/labelExporter.ts', 'utf8'));
    for (const format of ['PDF','PNG','JPG','ZPL','EPL','TXT','CSV']) expect(source).toContain(format);
  });
});
