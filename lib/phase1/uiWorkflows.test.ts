import { describe, expect, it } from 'vitest';
import { filterRegulatorySubmissions, submissionCounts, validateReceivedSerialRows } from './uiWorkflows';

describe('phase 1 UI workflow helpers', () => {
  it('rejects duplicate and mismatched received serials', () => {
    const result = validateReceivedSerialRows([
      { serial_number: 'A-1', sku_code: 'SKU1', batch: 'B1', gtin: '123' },
      { serial_number: 'A-1', sku_code: 'SKU1', batch: 'B1', gtin: '123' },
      { serial_number: 'A-2', sku_code: 'SKU2', batch: 'B1', gtin: '123' },
    ], { skuCode: 'SKU1', batch: 'B1', gtin: '123' });
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected.map((item) => item.reason)).toEqual(['Duplicate serial in this file', 'SKU does not match the selected product']);
  });
  it('derives packaging counts and filters submissions', () => {
    const item = { request_id: 'req-1', submission_type: 'aggregation', status: 'warning', request_payload: { children: [{ level: 'unit' }, { level: 'box' }, { level: 'carton' }] } };
    expect(submissionCounts(item.request_payload)).toEqual({ total: 3, units: 1, boxes: 1, cartons: 1, pallets: 0 });
    expect(filterRegulatorySubmissions([item], { query: 'warning', type: 'aggregation', status: '' })).toHaveLength(1);
    expect(filterRegulatorySubmissions([item], { query: 'accepted', type: '', status: '' })).toHaveLength(0);
  });
});
