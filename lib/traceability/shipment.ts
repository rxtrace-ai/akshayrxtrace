import type { EpcisEvent } from '@/lib/epcis/v2';

export type HierarchyCounts = { pallets: number; cartons: number; boxes: number; units: number };

export function isShipmentHierarchyComplete(counts: HierarchyCounts) {
  return counts.pallets > 0 && counts.cartons > 0 && counts.boxes > 0 && counts.units > 0;
}

export function isEveryPalletHierarchyComplete(counts: Map<string, Omit<HierarchyCounts, 'pallets'>>) {
  return counts.size > 0 && [...counts.values()].every((item) => item.cartons > 0 && item.boxes > 0 && item.units > 0);
}

export function shippingEvent(input: {
  eventTime: string;
  shipmentNumber: string;
  requestId: string;
  companyId: string;
  palletSsccs: string[];
  destinationName: string;
  destinationGln?: string | null;
  countryCode?: string | null;
  profileKey?: string | null;
}): EpcisEvent {
  const date = new Date(input.eventTime);
  if (Number.isNaN(date.getTime())) throw new Error('Event time is invalid');
  if (!input.requestId.trim() || !input.companyId.trim() || !input.shipmentNumber.trim()) throw new Error('Shipment identifiers are required');
  if (!input.palletSsccs.length || input.palletSsccs.some((sscc) => !/^\d{18}$/.test(sscc))) throw new Error('Shipment requires valid 18-digit pallet SSCCs');
  return {
    type: 'TransactionEvent',
    eventTime: date.toISOString(),
    eventTimeZoneOffset: '+00:00',
    action: 'OBSERVE',
    bizStep: 'urn:epcglobal:cbv:bizstep:shipping',
    disposition: 'urn:epcglobal:cbv:disp:in_transit',
    epcList: input.palletSsccs.map((sscc) => `https://id.gs1.org/00/${sscc}`),
    bizTransactionList: [{ type: 'urn:epcglobal:cbv:btt:po', bizTransaction: `urn:rxtrace:shipment:${encodeURIComponent(input.shipmentNumber)}` }],
    destinationList: [{ type: 'urn:epcglobal:cbv:sdt:location', destination: input.destinationGln ? `https://id.gs1.org/414/${input.destinationGln}` : input.destinationName }],
    'rxtrace:companyId': input.companyId,
    'rxtrace:countryCode': input.countryCode || null,
    'rxtrace:profileKey': input.profileKey || null,
    'rxtrace:requestId': input.requestId,
    'rxtrace:correlationId': input.requestId,
  };
}

export function receivingEvent(input: { eventTime: string; requestId: string; companyId: string; palletSsccs: string[]; destinationGln?: string | null }): EpcisEvent {
  const event = shippingEvent({ ...input, shipmentNumber: 'receipt', destinationName: 'receiving-location' });
  return { ...event, type: 'TransactionEvent', bizStep: 'urn:epcglobal:cbv:bizstep:receiving', disposition: 'urn:epcglobal:cbv:disp:in_progress' };
}
