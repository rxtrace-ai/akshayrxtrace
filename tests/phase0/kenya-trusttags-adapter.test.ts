import { describe, expect, it } from 'vitest';
import { hasEnterprisePermission } from '@/lib/phase1/auth';
import { buildTrustTagsCsv, reconcileTrustTagsRows, validateKenyaHierarchy, type KenyaUnitRow } from '@/lib/regulatory/adapters';
import { createEpcis12Xml } from '@/lib/epcis/v1_2';
import { createEpcisDocument, type EpcisEvent } from '@/lib/epcis/v2';

function sscc(prefix: string) {
  let sum = 0;
  for (let i = 16; i >= 0; i--) sum += Number(prefix[i]) * ((16 - i) % 2 === 0 ? 3 : 1);
  return `${prefix}${(10 - sum % 10) % 10}`;
}

function row(overrides: Partial<KenyaUnitRow> = {}): KenyaUnitRow {
  return { row: 2, skuId: 'sku-1', skuCode: 'RX-1', skuName: 'Product A', gtin: '09506000134352', batch: 'LOT-A', mfd: '2026-01-01', expiry: '2027-01-01', productRegistration: 'KE-REG-1', serial: 'SERIAL-1', boxId: 'box-1', cartonId: 'carton-1', palletId: 'pallet-1', boxSscc: sscc('00000000000000001'), cartonSscc: sscc('00000000000000002'), palletSscc: sscc('00000000000000003'), ...overrides };
}

function assertWellFormedXml(input: string) {
  const withoutDeclaration = input.replace(/^<\?xml[^?]*\?>\s*/, '');
  const tokens = withoutDeclaration.match(/<[^>]+>/g) || [];
  const stack: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('<!--') || token.startsWith('<?')) continue;
    if (token.startsWith('</')) {
      expect(stack.pop()).toBe(token.slice(2, -1));
    } else if (!token.endsWith('/>')) {
      const name = token.slice(1).split(/[\s>]/, 1)[0];
      if (!name.startsWith('!')) stack.push(name);
    }
  }
  expect(stack).toEqual([]);
}

describe('Kenya / TrustTags adapter', () => {
  it('accepts a valid GTIN, product registration, dates, serial and complete hierarchy', () => {
    const result = validateKenyaHierarchy([row()], [row().palletSscc], { skuId: 'sku-1', batch: 'LOT-A' });
    expect(result.valid).toBe(true);
    expect(result.counts).toEqual({ units: 1, boxes: 1, cartons: 1, pallets: 1 });
  });

  it('reports invalid GTIN, missing registration and invalid batch dates', () => {
    const result = validateKenyaHierarchy([row({ gtin: '123', productRegistration: '', mfd: '2026-02-30', expiry: '2027-02-30' })]);
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toEqual(expect.arrayContaining(['invalid_gtin','missing_registration','invalid_mfd','invalid_expiry']));
    const order = validateKenyaHierarchy([row({ mfd: '2026-02-01', expiry: '2026-01-01' })]);
    expect(order.errors.some((item) => item.code === 'date_order')).toBe(true);
  });

  it('rejects duplicate serials, duplicate SSCCs, mixed pallets and incomplete hierarchy', () => {
    const first = row();
    const second = row({ row: 3, serial: first.serial, skuId: 'sku-2', batch: 'LOT-B', boxId: 'box-2', boxSscc: first.palletSscc });
    const result = validateKenyaHierarchy([first, second], [first.palletSscc], { skuId: 'sku-1', batch: 'LOT-A' });
    expect(result.errors.map((item) => item.code)).toEqual(expect.arrayContaining(['duplicate_serial','duplicate_sscc','mixed_data','selection_mismatch']));
    const incomplete = validateKenyaHierarchy([row({ cartonId: null, cartonSscc: '' })]);
    expect(incomplete.errors.some((item) => item.code === 'incomplete_hierarchy')).toBe(true);
  });

  it('exports one row per unique container with parent SSCC relationships', () => {
    const first = row();
    const second = row({ row: 3, serial: 'SERIAL-2' });
    const csv = buildTrustTagsCsv([first, second], { shipmentReference: 'SHP-1' });
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(6); // header, two units, one each box/carton/pallet
    expect(lines.filter((line) => line.includes('box'))).toHaveLength(1);
    expect(csv).toContain(first.boxSscc);
    expect(csv).toContain(first.cartonSscc);
    expect(csv).toContain(first.palletSscc);
    expect(csv).toContain('SHP-1');
  });

  it('imports accepted, rejected, duplicate, unknown and wrong-version response rows without dropping them', () => {
    const fields = ['record_id','sku','batch','packaging_level','parent_sscc','status','rejection_code','rejection_message','request_id','file_version'];
    const rows = [
      { record_id: 'SERIAL-1', sku: 'RX-1', batch: 'LOT-A', packaging_level: 'unit', status: 'accepted', request_id: 'request-1', file_version: 'ke-1.0.0/trusttags-csv-v1' },
      { record_id: 'SERIAL-2', sku: 'RX-1', batch: 'LOT-A', packaging_level: 'unit', status: 'rejected', rejection_code: 'BAD_DATA', rejection_message: 'Invalid field', request_id: 'request-1', file_version: 'ke-1.0.0/trusttags-csv-v1' },
      { record_id: 'SERIAL-1', sku: 'RX-1', batch: 'LOT-A', packaging_level: 'unit', status: 'accepted', request_id: 'request-1', file_version: 'ke-1.0.0/trusttags-csv-v1' },
      { record_id: 'UNKNOWN', sku: 'RX-1', batch: 'LOT-A', packaging_level: 'unit', status: 'accepted', request_id: 'request-1', file_version: 'ke-1.0.0/trusttags-csv-v1' },
      { record_id: 'SERIAL-3', sku: 'RX-1', batch: 'LOT-A', packaging_level: 'unit', status: 'accepted', request_id: 'request-1', file_version: 'old-version' },
    ];
    const result = reconcileTrustTagsRows(rows, fields, 'ke-1.0.0/trusttags-csv-v1', 'request-1', new Set(['SERIAL-1','SERIAL-2']));
    expect(result.headerErrors).toEqual([]);
    expect(result.rows.map((item) => item.status)).toEqual(['accepted','rejected','duplicate','unknown','rejected']);
    expect(result.rows[1].rejectionCode).toBe('BAD_DATA');
    expect(result.rows[4].rejectionCode).toBe('FILE_VERSION_MISMATCH');
    expect(result.rows).toHaveLength(5);
  });

  it('creates parseable EPCIS 2.0 JSON-LD and well-formed EPCIS 1.2 XML', () => {
    const events: EpcisEvent[] = [{ type: 'ObjectEvent', eventTime: '2026-12-01T12:00:00.000Z', eventTimeZoneOffset: '+00:00', action: 'ADD', bizStep: 'urn:epcglobal:cbv:bizstep:commissioning', epcList: ['https://id.gs1.org/01/09506000134352/21/SERIAL-1'], ilmd: { lotNumber: 'LOT-A', itemExpirationDate: '2027-01-01' }, 'rxtrace:sku': 'RX-1' }];
    expect(JSON.parse(JSON.stringify(createEpcisDocument(events))).schemaVersion).toBe('2.0');
    const xml = createEpcis12Xml(events, '2026-12-01T12:00:00.000Z');
    expect(xml).toContain('schemaVersion="1.2"');
    expect(xml).toContain('<cbvmda:lotNumber>LOT-A</cbvmda:lotNumber>');
    assertWellFormedXml(xml);
  });

  it('allows line supervisors to export assigned line data and limits auditors to view/download permission', () => {
    expect(hasEnterprisePermission('line_supervisor', 'export.epcis')).toBe(true);
    expect(hasEnterprisePermission('auditor', 'export.epcis')).toBe(true);
    expect(hasEnterprisePermission('auditor', 'regulatory.manage')).toBe(false);
    expect(hasEnterprisePermission('operator', 'export.epcis')).toBe(false);
  });
});
