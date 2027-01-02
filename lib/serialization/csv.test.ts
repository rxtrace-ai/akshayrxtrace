import { describe, expect, it } from 'vitest';
import { serializeExternalSerialImportTemplate, serializeUnitCodesCsv } from './csv';

describe('unit code CSV serialization', () => {
  it('exports a common external serial template with serial_number required', () => {
    expect(serializeExternalSerialImportTemplate()).toBe('serial_number,sku_code,gtin,batch,payload');
  });

  it('retains GS1 serial CSV details', () => {
    expect(serializeUnitCodesCsv([{ skuCode: 'SKU1', gtin: '09506000134352', batch: 'LOT-1', mfd: '2025-01-02', expiry: '2027-01-02', serial: 'S1', payload: 'GS1' }]))
      .toContain('S1');
  });
});
