import { describe, expect, it } from 'vitest';
import { createEpcis12Xml } from '@/lib/epcis/v1_2';

describe('EPCIS 1.2 XML export', () => {
  it('serializes unit commissioning and required metadata with escaped values', () => {
    const xml = createEpcis12Xml([{
      type: 'ObjectEvent', eventTime: '2026-12-27T00:00:00.000Z', eventTimeZoneOffset: '+00:00', action: 'ADD',
      epcList: ['https://id.gs1.org/01/09506000134352/21/S%261'], bizStep: 'urn:epcglobal:cbv:bizstep:commissioning',
      disposition: 'urn:epcglobal:cbv:disp:active', ilmd: { lotNumber: 'B&7', itemExpirationDate: '2027-01-01' },
      'rxtrace:companyId': 'company-1', 'rxtrace:plantId': 'plant-1', 'rxtrace:requestId': 'request-1',
    }], '2026-12-27T00:00:01.000Z');
    expect(xml).toContain('schemaVersion="1.2"');
    expect(xml).toContain('<epc>https://id.gs1.org/01/09506000134352/21/S%261</epc>');
    expect(xml).toContain('<rxtrace:lotNumber>B&amp;7</rxtrace:lotNumber>');
    expect(xml).toContain('<rxtrace:companyId>company-1</rxtrace:companyId>');
  });
  it('exports an aggregation parent and child relationship', () => {
    const xml = createEpcis12Xml([{ type: 'AggregationEvent', eventTime: '2026-12-27T00:00:00Z', parentID: 'https://id.gs1.org/00/123456789012345675', childEPCs: ['https://id.gs1.org/00/123456789012345682'] }]);
    expect(xml).toContain('<parentID>https://id.gs1.org/00/123456789012345675</parentID>');
    expect(xml).toContain('<childEPCs><epc>https://id.gs1.org/00/123456789012345682</epc></childEPCs>');
  });
});
