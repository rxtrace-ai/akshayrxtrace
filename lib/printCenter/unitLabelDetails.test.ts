import { describe, expect, it } from 'vitest';
import { formatUnitLabelDetails } from './unitLabelDetails';

describe('formatUnitLabelDetails', () => {
  it('shows SKU Master MFD and MRP for a label', () => {
    expect(formatUnitLabelDetails({ product: 'SKU1', gtin: '09506000134352', batch: 'LOT-1', mfd: '2025-01-02', expiry: '2027-01-02', mrp: '12.50', serial: 'EXT-1' }))
      .toContain('Batch LOT-1  MFD 2025-01-02  Expiry 2027-01-02  MRP 12.50');
  });
});
