import { describe, expect, it } from 'vitest';
import { parseExternalSerialImportCsv, serializeExternalSerialImportTemplate, serializeUnitCodesCsv } from './csv';

describe('unit code CSV serialization', () => {
  it('exports a common external serial template with serial_number required', () => {
    expect(serializeExternalSerialImportTemplate()).toBe('serial_number,sku_code,gtin,batch,payload');
  });

  it('retains GS1 serial CSV details', () => {
    expect(serializeUnitCodesCsv([{ skuCode: 'SKU1', gtin: '09506000134352', batch: 'LOT-1', mfd: '2025-01-02', expiry: '2027-01-02', serial: 'S1', payload: 'GS1' }]))
      .toContain('S1');
  });

  it('parses a serial_number-only file and canonicalizes its header', () => {
    expect(parseExternalSerialImportCsv('\uFEFFSerial_Number\r\nTT-1\r\nTT-2\r\n')).toEqual({
      fields: ['serial_number'],
      rows: [{ serial_number: 'TT-1' }, { serial_number: 'TT-2' }],
      errors: [],
    });
  });
});
