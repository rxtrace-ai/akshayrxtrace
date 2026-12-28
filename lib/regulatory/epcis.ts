import { aggregationEvent, commissioningEvent, gs1DigitalLink, type EpcisEvent } from '@/lib/epcis/v2';
import type { KenyaUnitRow } from '@/lib/regulatory/adapters';

function ssccEpc(value: string) { return `https://id.gs1.org/00/${value}`; }

export function buildKenyaEpcisEvents(input: {
  rows: KenyaUnitRow[]; companyId: string; requestId: string; countryCode: 'KE'; profileKey: string;
  createdAt?: string; plantGln?: string | null; shipmentEvents?: EpcisEvent[];
}) {
  const at = input.createdAt || new Date().toISOString();
  const events: EpcisEvent[] = input.rows.map((row, index) => ({
    ...commissioningEvent({ gtin: row.gtin, serial: row.serial, batch: row.batch, expiry: row.expiry, eventTime: at,
      requestId: `${input.requestId}:commission:${index + 1}`, companyId: input.companyId, countryCode: input.countryCode,
      profileKey: input.profileKey, plantGln: input.plantGln || null }),
    ilmd: { lotNumber: row.batch, itemExpirationDate: row.expiry, manufacturingDate: row.mfd, productRegistrationId: row.productRegistration },
    'rxtrace:sku': row.skuCode,
    'rxtrace:productRegistrationId': row.productRegistration,
  }));
  const byBox = new Map<string, KenyaUnitRow[]>();
  const byCarton = new Map<string, KenyaUnitRow[]>();
  const byPallet = new Map<string, KenyaUnitRow[]>();
  for (const row of input.rows) {
    byBox.set(row.boxSscc, [...(byBox.get(row.boxSscc) || []), row]);
    byCarton.set(row.cartonSscc, [...(byCarton.get(row.cartonSscc) || []), row]);
    byPallet.set(row.palletSscc, [...(byPallet.get(row.palletSscc) || []), row]);
  }
  const addAggregation = (parentSscc: string, childEpcs: string[], kind: string) => {
    if (!parentSscc || !childEpcs.length) return;
    events.push({ ...aggregationEvent({ parentSscc, childEpcs, eventTime: at,
      requestId: `${input.requestId}:pack:${kind}:${parentSscc}`, companyId: input.companyId,
      countryCode: input.countryCode, profileKey: input.profileKey }),
      'rxtrace:packagingLevel': kind,
    });
  };
  for (const [sscc, rows] of byBox) addAggregation(sscc, rows.map((row) => gs1DigitalLink(row.gtin, row.serial)), 'box');
  for (const [sscc, rows] of byCarton) addAggregation(sscc, [...new Set(rows.map((row) => ssccEpc(row.boxSscc)))], 'carton');
  for (const [sscc, rows] of byPallet) addAggregation(sscc, [...new Set(rows.map((row) => ssccEpc(row.cartonSscc)))], 'pallet');
  if (input.shipmentEvents?.length) events.push(...input.shipmentEvents);
  return events;
}

export function reconciliationCsv(rows: Array<{ record_identifier: string | null; sku: string | null; batch: string | null; packaging_level: string | null; parent_sscc: string | null; outcome: string; rejection_code: string | null; rejection_message: string | null; imported_at: string | null; source_file: string; request_id: string }>) {
  const headers = ['record_identifier','sku','batch','packaging_level','parent_sscc','status','rejection_code','rejection_message','imported_timestamp','source_file','request_id'];
  const escape = (value: unknown) => { const text = String(value ?? ''); return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  return [headers.join(','), ...rows.map((row) => [row.record_identifier,row.sku,row.batch,row.packaging_level,row.parent_sscc,row.outcome,row.rejection_code,row.rejection_message,row.imported_at,row.source_file,row.request_id].map(escape).join(','))].join('\r\n');
}
