import { describe, expect, it } from 'vitest';
import { buildSsccElementString, buildUniversalGs1, parseExternalSerialRows, GS } from '@/lib/gs1/universal';
import { KENYA_DEFAULT_PROFILE, validateKenyaBatch } from '@/lib/compliance/kenya';
import { createTrustTagsAggregationPayload, mockTrustTagsResponse } from '@/lib/integrations/trusttags/payload';
import { validateAggregationScans } from '@/lib/aggregation/scanSession';
import { serializeUnitCodesCsv } from '@/lib/serialization/csv';
import { parsePayload } from '@/lib/parsePayload';
import { validateGTIN } from '@/lib/gs1/gtin';

describe('Phase 1 serialization and adapters', () => {
  it('accepts only numeric GS1 GTIN lengths with a valid check digit', () => {
    for (const gtin of ['96385074', '036000291452', '4006381333931', '00036000291452']) {
      expect(validateGTIN(gtin).valid).toBe(true);
    }
    for (const gtin of ['123456789', '12345678901', '1234567890123X', ' 4006381333931 ']) {
      expect(validateGTIN(gtin).valid).toBe(false);
    }
  });
  it('builds fixed AIs before variable fields and terminates AI 10', () => {
    const payload = buildUniversalGs1({ gtin: '12345678901231', batch: 'B1', serial: 'S1', mfd: '2026-01-02', expiry: '2027-02-03' });
    expect(payload).toBe(`0112345678901231112601021727020310B1${GS}21S1`);
    expect(parsePayload(payload).mode).toBe('GS1');
  });
  it('rejects invalid dates, GTIN and duplicate imported serials', () => {
    expect(() => buildUniversalGs1({ gtin: '12345678901230', batch: 'B1', serial: 'S1', expiry: '2027-02-30' })).toThrow();
    expect(() => parseExternalSerialRows([{ serial: 's1' }, { serial: 'S1' }])).toThrow(/Duplicate serial/);
  });
  it('validates a configurable Kenya profile separately from GS1', () => {
    expect(validateKenyaBatch(KENYA_DEFAULT_PROFILE, { gtin: '12345678901231', batch: 'B1', mfd: '2026-01-02', expiry: '2027-02-03' }))
      .toContain('Product registration identifier is required by this profile');
  });
  it('prepares a mock TrustTags request without claiming live submission', () => {
    const payload = createTrustTagsAggregationPayload({ request_id: 'r1', company_id: 'c1', event_time: '2026-01-01T00:00:00Z', parent: { level: 'box', sscc: '000123456789012343' }, children: [{ level: 'unit', code: 'S1' }] });
    expect(mockTrustTagsResponse(payload).live_submission).toBe(false);
  });
  it('detects duplicate and wrong-level aggregation scans', () => {
    expect(validateAggregationScans({ code: 'BOX', level: 'box' }, [{ code: 'S1', level: 'unit', batch: 'B2' }, { code: 'S1', level: 'unit', batch: 'B1' }], 'B1'))
      .toEqual(expect.arrayContaining(['Duplicate child scan detected', 'Wrong-batch child scan detected']));
  });
  it('validates and formats SSCC AI 00', () => {
    expect(buildSsccElementString('000123456789012343')).toBe('00000123456789012343');
    expect(() => buildSsccElementString('000123456789012345')).toThrow(/check digit/);
  });
  it('exports Excel-compatible quoted CSV and escapes embedded quotes', () => {
    expect(serializeUnitCodesCsv([{ skuCode: 'SKU', gtin: '00012345678905', batch: 'LOT "A"', mfd: '2026-01-02', expiry: '2027-01-02', serial: 'S1', payload: '0100012345678905' }]))
      .toContain('"LOT ""A"""');
  });
});
