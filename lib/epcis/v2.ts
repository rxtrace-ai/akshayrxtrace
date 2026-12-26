export type EpcisEvent = Record<string, unknown> & { type: string; eventTime: string };

export type CommissionedUnit = {
  gtin: string;
  serial: string;
  batch: string;
  expiry: string;
  eventTime: string;
  requestId: string;
  companyId: string;
  countryCode?: string | null;
  profileKey?: string | null;
  plantGln?: string | null;
};

export function gs1DigitalLink(gtin: string, serial: string) {
  if (!/^\d{14}$/.test(gtin)) throw new Error('EPCIS export requires a normalized 14-digit GTIN');
  if (!serial || serial.length > 80) throw new Error('EPCIS export requires a valid unit serial');
  return `https://id.gs1.org/01/${gtin}/21/${encodeURIComponent(serial)}`;
}

export function commissioningEvent(input: CommissionedUnit): EpcisEvent {
  const eventTime = new Date(input.eventTime);
  if (Number.isNaN(eventTime.getTime())) throw new Error('EPCIS event time is invalid');
  if (!input.batch.trim() || !input.requestId.trim() || !input.companyId.trim()) {
    throw new Error('EPCIS commissioning requires batch, company, and request identifiers');
  }
  const event: EpcisEvent = {
    type: 'ObjectEvent',
    eventTime: eventTime.toISOString(),
    eventTimeZoneOffset: '+00:00',
    action: 'ADD',
    bizStep: 'urn:epcglobal:cbv:bizstep:commissioning',
    disposition: 'urn:epcglobal:cbv:disp:active',
    epcList: [gs1DigitalLink(input.gtin, input.serial)],
    ilmd: { lotNumber: input.batch, itemExpirationDate: input.expiry },
    'rxtrace:companyId': input.companyId,
    'rxtrace:countryCode': input.countryCode || null,
    'rxtrace:profileKey': input.profileKey || null,
    'rxtrace:requestId': input.requestId,
  };
  if (input.plantGln) event.readPoint = { id: `https://id.gs1.org/414/${input.plantGln}` };
  return event;
}

export function aggregationEvent(input: {
  parentSscc: string;
  childEpcs: string[];
  eventTime: string;
  requestId: string;
  companyId: string;
  countryCode?: string | null;
  profileKey?: string | null;
}): EpcisEvent {
  const eventTime = new Date(input.eventTime);
  if (Number.isNaN(eventTime.getTime())) throw new Error('EPCIS event time is invalid');
  if (!/^\d{18}$/.test(input.parentSscc) || !input.childEpcs.length || input.childEpcs.some((value) => !value)) {
    throw new Error('EPCIS aggregation requires a valid parent SSCC and child EPCs');
  }
  return {
    type: 'AggregationEvent',
    eventTime: eventTime.toISOString(),
    eventTimeZoneOffset: '+00:00',
    action: 'ADD',
    bizStep: 'urn:epcglobal:cbv:bizstep:packing',
    disposition: 'urn:epcglobal:cbv:disp:in_progress',
    parentID: `https://id.gs1.org/00/${input.parentSscc}`,
    childEPCs: input.childEpcs,
    'rxtrace:companyId': input.companyId,
    'rxtrace:countryCode': input.countryCode || null,
    'rxtrace:profileKey': input.profileKey || null,
    'rxtrace:requestId': input.requestId,
  };
}

export function createEpcisDocument(events: EpcisEvent[], createdAt = new Date().toISOString()) {
  const creationDate = new Date(createdAt);
  if (Number.isNaN(creationDate.getTime())) throw new Error('EPCIS document creation time is invalid');
  return {
    '@context': [
      'https://ref.gs1.org/standards/epcis/epcis-context.jsonld',
      { rxtrace: 'https://rxtrace.app/epcis/v2/' },
    ],
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: creationDate.toISOString(),
    epcisBody: { eventList: events },
  };
}

export function validateEpcisEvents(events: EpcisEvent[]) {
  const errors: Array<{ index: number; message: string }> = [];
  events.forEach((event, index) => {
    if (!event.type || !event.eventTime) errors.push({ index, message: 'Event type and event time are required' });
    if (!['ObjectEvent', 'AggregationEvent', 'TransactionEvent', 'TransformationEvent'].includes(event.type)) {
      errors.push({ index, message: `Unsupported EPCIS event type: ${event.type}` });
    }
  });
  return { valid: errors.length === 0, errors };
}
