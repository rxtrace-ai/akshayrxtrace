import type { EpcisEvent } from '@/lib/epcis/v2';

const EPCIS_NS = 'urn:epcglobal:epcis:xsd:1';
const CBV_NS = 'urn:epcglobal:cbv:mda';
const RXTRACE_NS = 'https://rxtrace.app/epcis/v2/';

function xml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function textElement(name: string, value: unknown) {
  return `<${name}>${xml(value)}</${name}>`;
}

function extension(event: EpcisEvent): string {
  const keys = ['rxtrace:companyId', 'rxtrace:plantId', 'rxtrace:shipmentId', 'rxtrace:shipmentNumber', 'rxtrace:countryCode', 'rxtrace:profileKey', 'rxtrace:requestId'];
  const attrs = keys.filter((key) => event[key] != null).map((key) => textElement(`rxtrace:${key.slice('rxtrace:'.length)}`, event[key])).join('');
  const ilmd = event.ilmd && typeof event.ilmd === 'object'
    ? Object.entries(event.ilmd as Record<string, unknown>).map(([key, value]) => textElement(`rxtrace:${key}`, value)).join('')
    : '';
  return attrs || ilmd ? `<extension>${attrs}${ilmd}</extension>` : '';
}

export function createEpcis12Xml(events: EpcisEvent[], createdAt = new Date().toISOString()): string {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) throw new Error('EPCIS document creation time is invalid');
  const xmlEvents = events.map((event) => {
    const name = event.type;
    if (!['ObjectEvent', 'AggregationEvent', 'TransactionEvent', 'TransformationEvent'].includes(name)) throw new Error(`Unsupported EPCIS event type: ${name}`);
    const epcs = (Array.isArray(event.epcList) ? event.epcList : []).map((epc) => textElement('epc', epc)).join('');
    const children = (Array.isArray(event.childEPCs) ? event.childEPCs : []).map((epc) => textElement('epc', epc)).join('');
    const parent = event.parentID ? textElement('parentID', event.parentID) : '';
    const epcList = epcs ? `<epcList>${epcs}</epcList>` : '';
    const childEPCs = children ? `<childEPCs>${children}</childEPCs>` : '';
    const body = [
      textElement('eventTime', new Date(String(event.eventTime)).toISOString()),
      textElement('eventTimeZoneOffset', event.eventTimeZoneOffset || '+00:00'),
      event.action ? textElement('action', event.action) : '',
      epcList,
      parent,
      childEPCs,
      event.bizStep ? textElement('bizStep', event.bizStep) : '',
      event.disposition ? textElement('disposition', event.disposition) : '',
      event.readPoint && typeof event.readPoint === 'object' && (event.readPoint as any).id ? `<readPoint><id>${xml((event.readPoint as any).id)}</id></readPoint>` : '',
      extension(event),
    ].join('');
    return `<${name}>${body}</${name}>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<epcis:EPCISDocument xmlns:epcis="${EPCIS_NS}" xmlns:cbvmda="${CBV_NS}" xmlns:rxtrace="${RXTRACE_NS}" schemaVersion="1.2" creationDate="${created.toISOString()}"><EPCISBody><EventList>${xmlEvents}</EventList></EPCISBody></epcis:EPCISDocument>`;
}
