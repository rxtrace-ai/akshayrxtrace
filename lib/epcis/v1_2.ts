import type { EpcisEvent } from '@/lib/epcis/v2';

const EPCIS_NS = 'urn:epcglobal:epcis:xsd:1';
const CBV_MDA_NS = 'urn:epcglobal:cbv:mda';
const RXTRACE_NS = 'https://rxtrace.app/epcis/v2/';

function xml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function element(name: string, value: unknown) { return `<${name}>${xml(value)}</${name}>`; }
function identifierElement(name: string, value: unknown) { return value ? `<${name}><id>${xml(value)}</id></${name}>` : ''; }

function listElement(name: string, values: unknown, itemName: string) {
  if (!Array.isArray(values) || !values.length) return '';
  const items = values.map((value) => {
    if (!value || typeof value !== 'object') return '';
    const item = value as Record<string, unknown>;
    const attrs = item.type ? ` type="${xml(item.type)}"` : '';
    const valueKey = itemName === 'bizTransaction' ? 'bizTransaction' : itemName;
    const content = item[valueKey];
    return content == null ? '' : `<${itemName}${attrs}>${xml(content)}</${itemName}>`;
  }).join('');
  return items ? `<${name}>${items}</${name}>` : '';
}

function extension(event: EpcisEvent): string {
  const rxtrace = Object.entries(event).filter(([key, value]) => key.startsWith('rxtrace:') && value != null)
    .map(([key, value]) => element(`rxtrace:${key.slice('rxtrace:'.length)}`, value)).join('');
  const ilmd = event.ilmd && typeof event.ilmd === 'object' ? event.ilmd as Record<string, unknown> : {};
  const ilmdItems = [
    ilmd.lotNumber != null ? `${element('cbvmda:lotNumber', ilmd.lotNumber)}${element('rxtrace:lotNumber', ilmd.lotNumber)}` : '',
    ilmd.itemExpirationDate != null ? `${element('cbvmda:itemExpirationDate', ilmd.itemExpirationDate)}${element('rxtrace:itemExpirationDate', ilmd.itemExpirationDate)}` : '',
    ilmd.manufacturingDate != null ? element('rxtrace:manufacturingDate', ilmd.manufacturingDate) : '',
    ilmd.productRegistrationId != null ? element('rxtrace:productRegistrationId', ilmd.productRegistrationId) : '',
  ].join('');
  const ilmdBlock = ilmdItems ? `<ilmd>${ilmdItems}</ilmd>` : '';
  return rxtrace || ilmdBlock ? `<extension>${rxtrace}${ilmdBlock}</extension>` : '';
}

function eventXml(event: EpcisEvent): string {
  const type = event.type;
  if (!['ObjectEvent', 'AggregationEvent', 'TransactionEvent', 'TransformationEvent'].includes(type)) throw new Error(`Unsupported EPCIS event type: ${type}`);
  const eventTime = new Date(String(event.eventTime));
  if (Number.isNaN(eventTime.getTime())) throw new Error('EPCIS event time is invalid');
  const epcList = Array.isArray(event.epcList) && event.epcList.length ? `<epcList>${event.epcList.map((epc) => element('epc', epc)).join('')}</epcList>` : '';
  const childEpcs = Array.isArray(event.childEPCs) && event.childEPCs.length ? `<childEPCs>${event.childEPCs.map((epc) => element('epc', epc)).join('')}</childEPCs>` : '';
  const parent = event.parentID ? element('parentID', event.parentID) : '';
  const common = [
    element('eventTime', eventTime.toISOString()),
    element('eventTimeZoneOffset', event.eventTimeZoneOffset || '+00:00'),
    event.recordTime ? element('recordTime', event.recordTime) : '',
    event.eventID ? element('eventID', event.eventID) : '',
  ].join('');
  const body = [
    common,
    epcList,
    parent,
    childEpcs,
    event.action ? element('action', event.action) : '',
    event.bizStep ? element('bizStep', event.bizStep) : '',
    event.disposition ? element('disposition', event.disposition) : '',
    identifierElement('readPoint', (event.readPoint as any)?.id),
    identifierElement('bizLocation', (event.bizLocation as any)?.id),
    listElement('bizTransactionList', event.bizTransactionList, 'bizTransaction'),
    listElement('sourceList', event.sourceList, 'source'),
    listElement('destinationList', event.destinationList, 'destination'),
    extension(event),
  ].join('');
  return `<${type}>${body}</${type}>`;
}

export function createEpcis12Xml(events: EpcisEvent[], createdAt = new Date().toISOString()): string {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) throw new Error('EPCIS document creation time is invalid');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<epcis:EPCISDocument xmlns="${EPCIS_NS}" xmlns:epcis="${EPCIS_NS}" xmlns:cbvmda="${CBV_MDA_NS}" xmlns:rxtrace="${RXTRACE_NS}" schemaVersion="1.2" creationDate="${created.toISOString()}"><EPCISBody><EventList>${events.map(eventXml).join('')}</EventList></EPCISBody></epcis:EPCISDocument>`;
}
