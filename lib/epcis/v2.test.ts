import { describe, expect, it } from 'vitest';
import { aggregationEvent, commissioningEvent, createEpcisDocument, gs1DigitalLink, validateEpcisEvents } from './v2';

describe('EPCIS 2.0 serialization', () => {
  it('builds a commissioning ObjectEvent with GTIN, serial, lot, expiry and correlation metadata', () => {
    const event = commissioningEvent({
      gtin: '00036000291452', serial: 'SER-1', batch: 'LOT-9', expiry: '2027-12-31',
      eventTime: '2026-12-26T12:00:00Z', requestId: 'req-1', companyId: 'co-1', countryCode: 'KE', profileKey: 'kenya-configurable-v1',
    });
    expect(event.type).toBe('ObjectEvent');
    expect(event.epcList).toEqual([gs1DigitalLink('00036000291452', 'SER-1')]);
    expect(event.ilmd).toEqual({ lotNumber: 'LOT-9', itemExpirationDate: '2027-12-31' });
    expect(event['rxtrace:requestId']).toBe('req-1');
  });
  it('exports EPCIS 2.0 JSON-LD and reports unsupported event types', () => {
    const document = createEpcisDocument([{ type: 'ObjectEvent', eventTime: '2026-12-26T12:00:00Z' }], '2026-12-26T12:00:00Z');
    expect(document.schemaVersion).toBe('2.0');
    expect(document.epcisBody.eventList).toHaveLength(1);
    expect(validateEpcisEvents([{ type: 'Unsupported', eventTime: '2026-12-26T12:00:00Z' }]).valid).toBe(false);
  });
  it('exports physical parent-child aggregation with request correlation', () => {
    const event = aggregationEvent({ parentSscc: '100000000000000018', childEpcs: ['https://id.gs1.org/00/100000000000000025'], eventTime: '2026-12-26T10:00:00Z', requestId: 'agg-1', companyId: 'company-1' });
    expect(event.type).toBe('AggregationEvent');
    expect(event.parentID).toBe('https://id.gs1.org/00/100000000000000018');
    expect(event['rxtrace:requestId']).toBe('agg-1');
  });
});
