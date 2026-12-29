import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';
import { aggregationEvent, commissioningEvent, createEpcisDocument, gs1DigitalLink, validateEpcisEvents, type EpcisEvent } from '@/lib/epcis/v2';
import { createEpcis12Xml } from '@/lib/epcis/v1_2';

export const runtime = 'nodejs';

function csvCell(value: unknown) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function decodeEpcSerial(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

async function loadAllRows(makeQuery: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await makeQuery(offset, offset + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) return { data: rows, error: null };
  }
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'export.epcis')) return NextResponse.json({ success: false, errors: ['Your role cannot download EPCIS or reconciliation files'] }, { status: 403 });
  const url = new URL(req.url);
  const format = url.searchParams.get('format') || 'json';
  const batch = url.searchParams.get('batch')?.trim() || '';
  const shipmentId = url.searchParams.get('shipment_id')?.trim() || '';
  if (!batch && !shipmentId) return NextResponse.json({ success: false, errors: ['batch or shipment_id is required'] }, { status: 400 });
  if (!['json', 'xml', 'csv'].includes(format)) return NextResponse.json({ success: false, errors: ['format must be json, xml or csv'] }, { status: 400 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (!shipmentId && role !== 'company_admin') return NextResponse.json({ success: false, errors: ['Select a shipment in an assigned plant to export its traceability records.'] }, { status: 403 });

  const admin = getSupabaseAdmin();
  const events: EpcisEvent[] = [];
  const recordErrors: Array<{ index: number; message: string }> = [];
  if (batch) {
    const { data: labels, error } = await loadAllRows((from, to) => admin.from('labels_units')
      .select('id,gtin,serial,batch,expiry,created_at,generation_batch_id')
      .eq('company_id', context.companyId).eq('batch', batch).not('gtin', 'is', null)
      .order('created_at', { ascending: true }).range(from, to));
    if (error) return NextResponse.json({ success: false, errors: ['Unable to load company batch for export'] }, { status: 500 });
    const batchIds = [...new Set((labels || []).map((row: any) => row.generation_batch_id).filter(Boolean))];
    const generationBatches: any[] = [];
    for (let start = 0; start < batchIds.length; start += 500) {
      const { data, error } = await admin.from('code_generation_batches').select('id,request_id,meta').eq('company_id', context.companyId).in('id', batchIds.slice(start, start + 500));
      if (error) return NextResponse.json({ success: false, errors: ['Unable to load company generation batch metadata'] }, { status: 500 });
      generationBatches.push(...(data || []));
    }
    const byId = new Map((generationBatches || []).map((row: any) => [row.id, row]));
    for (const [index, label] of (labels || []).entries()) {
      const generation = byId.get((label as any).generation_batch_id) as any;
      try {
        events.push(commissioningEvent({
          gtin: String((label as any).gtin), serial: String((label as any).serial), batch: String((label as any).batch),
          expiry: String((label as any).expiry), eventTime: String((label as any).created_at),
          requestId: String(generation?.request_id || (label as any).id), companyId: context.companyId,
          countryCode: generation?.meta?.country_code || null,
          profileKey: generation?.meta?.compliance_profile || null,
        }));
      } catch {
        recordErrors.push({ index, message: 'A historical unit record did not contain valid commissioning data and was omitted' });
      }
    }
    const { data: sessions, error: sessionError } = await loadAllRows((from, to) => admin.from('aggregation_sessions')
      .select('id,parent_code,created_at,expected_batch').eq('company_id', context.companyId).eq('status', 'reconciled').eq('expected_batch', batch).range(from, to));
    if (sessionError) return NextResponse.json({ success: false, errors: ['Unable to load reconciled aggregation history'] }, { status: 500 });
    const sessionIds = (sessions || []).map((session: any) => session.id);
    const scans: any[] = [];
    for (let start = 0; start < sessionIds.length; start += 500) {
      const { data, error: scanError } = await loadAllRows((from, to) => admin.from('aggregation_scan_events').select('session_id,code,packaging_level,scanned_at,scan_status').eq('company_id', context.companyId).in('session_id', sessionIds.slice(start, start + 500)).eq('scan_status', 'accepted').range(from, to));
      if (scanError) return NextResponse.json({ success: false, errors: ['Unable to load aggregation scan history'] }, { status: 500 });
      scans.push(...(data || []));
    }
    const unitSerials = [...new Set((scans || []).filter((scan: any) => scan.packaging_level === 'unit').map((scan: any) => scan.code))];
    const unitLabels: any[] = [];
    for (let start = 0; start < unitSerials.length; start += 500) {
      const { data, error: unitError } = await admin.from('labels_units').select('serial,gtin').eq('company_id', context.companyId).in('serial', unitSerials.slice(start, start + 500));
      if (unitError) return NextResponse.json({ success: false, errors: ['Unable to resolve aggregated unit identities'] }, { status: 500 });
      unitLabels.push(...(data || []));
    }
    const gtinBySerial = new Map((unitLabels || []).map((label: any) => [label.serial, label.gtin]));
    for (const session of sessions || []) {
      const children = (scans || []).filter((scan: any) => scan.session_id === (session as any).id).flatMap((scan: any) => {
        if (scan.packaging_level === 'unit') {
          const gtin = gtinBySerial.get(scan.code);
          return gtin ? [gs1DigitalLink(String(gtin), String(scan.code))] : [];
        }
        return /^\d{18}$/.test(String(scan.code)) ? [`https://id.gs1.org/00/${scan.code}`] : [];
      });
      if (!children.length) continue;
      try {
        events.push(aggregationEvent({ parentSscc: String((session as any).parent_code), childEpcs: children, eventTime: String((scans || []).find((scan: any) => scan.session_id === (session as any).id)?.scanned_at || (session as any).created_at), requestId: String((session as any).id), companyId: context.companyId }));
      } catch { recordErrors.push({ index: events.length, message: 'A historical aggregation record did not contain valid EPCIS identifiers and was omitted' }); }
    }
    const { data: auditEvents, error: auditError } = await loadAllRows((from, to) => admin.from('traceability_events').select('payload')
      .eq('company_id', context.companyId).eq('event_type', 'aggregation')
      .contains('payload', { 'rxtrace:product': { batch } }).order('event_time', { ascending: true }).range(from, to));
    if (auditError) return NextResponse.json({ success: false, errors: ['Unable to load audited packaging events'] }, { status: 500 });
    const seenRequestIds = new Set(events.map((event) => String(event['rxtrace:requestId'] || '')));
    for (const row of auditEvents || []) {
      const payload = (row as any).payload;
      const requestId = String(payload?.['rxtrace:requestId'] || '');
      if (!payload?.type || !payload?.eventTime || (requestId && seenRequestIds.has(requestId))) continue;
      events.push(payload as EpcisEvent);
      if (requestId) seenRequestIds.add(requestId);
    }
  }
  if (shipmentId) {
    const { data: shipment, error: shipmentError } = await admin.from('shipments').select('id,plant_id,production_line_id,shipment_number')
      .eq('company_id', context.companyId).eq('id', shipmentId).maybeSingle();
    if (shipmentError || !shipment) return NextResponse.json({ success: false, errors: ['Shipment not found'] }, { status: 404 });
    if (!await canUsePlant(context, shipment.plant_id)) return NextResponse.json({ success: false, errors: ['You do not have access to this shipment plant.'] }, { status: 403 });
    if ((role === 'line_supervisor' && !shipment.production_line_id) || (shipment.production_line_id && !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, errors: ['You do not have access to this shipment production line.'] }, { status: 403 });
    const { data: records, error } = await loadAllRows((from, to) => admin.from('traceability_events').select('payload')
      .eq('company_id', context.companyId).eq('shipment_id', shipmentId).order('event_time', { ascending: true }).range(from, to));
    if (error) return NextResponse.json({ success: false, errors: ['Unable to load shipment event history'] }, { status: 500 });
    for (const record of records || []) {
      const payload = (record as any).payload;
      if (payload && typeof payload === 'object' && payload.type && payload.eventTime) events.push({
        ...(payload as EpcisEvent),
        'rxtrace:companyId': context.companyId,
        'rxtrace:plantId': shipment.plant_id || null,
        'rxtrace:shipmentId': shipment.id,
        'rxtrace:shipmentNumber': shipment.shipment_number,
      });
    }
  }
  const validation = validateEpcisEvents(events);
  const errors = [...validation.errors, ...recordErrors];
  if (format === 'csv') {
    const lines = ['eventType,eventTime,businessStep,disposition,gtin,serial,sscc,epcList,parentID,childEPCs,companyId,plantId,shipmentId,countryCode,profileKey,requestId,batch,expiry'];
    for (const event of events) {
      const epcList = Array.isArray(event.epcList) ? event.epcList.map(String) : [];
      const childEpcList = Array.isArray(event.childEPCs) ? event.childEPCs.map(String) : [];
      const epcs = [...epcList, ...childEpcList].join('|');
      const unitEpc = epcList.find((value) => /\/01\/\d{14}\/21\//.test(value)) || '';
      const gtin = unitEpc.match(/\/01\/(\d{14})\/21\//)?.[1] || (event['rxtrace:product'] as any)?.gtin || '';
      const serial = unitEpc.match(/\/21\/(.+)$/)?.[1] || '';
      const ssccSource = [event.parentID, ...childEpcList, ...epcList].find((value) => typeof value === 'string' && /\/00\/\d{18}$/.test(value as string));
      const sscc = typeof ssccSource === 'string' ? ssccSource.match(/\/00\/(\d{18})$/)?.[1] || '' : '';
      const ilmd = (event.ilmd || {}) as Record<string, unknown>;
      lines.push([event.type, event.eventTime, event.bizStep, event.disposition, gtin, decodeEpcSerial(serial), sscc, epcs, event.parentID, childEpcList.join('|'), event['rxtrace:companyId'], event['rxtrace:plantId'], event['rxtrace:shipmentId'], event['rxtrace:countryCode'], event['rxtrace:profileKey'], event['rxtrace:requestId'], ilmd.lotNumber, ilmd.itemExpirationDate].map(csvCell).join(','));
    }
    return new Response(lines.join('\r\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="rxtrace-epcis-reconciliation.csv"' } });
  }
  if (format === 'xml') {
    try {
      return new Response(createEpcis12Xml(events), { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': 'attachment; filename="rxtrace-epcis-1.2.xml"' } });
    } catch (error) {
      return NextResponse.json({ success: false, errors: ['Could not create the EPCIS 1.2 file. Check the selected shipment data and try again.'] }, { status: 422 });
    }
  }
  const document = createEpcisDocument(events);
  return NextResponse.json({ success: validation.valid && recordErrors.length === 0, requestId: crypto.randomUUID(), status: validation.valid && recordErrors.length === 0 ? 'ready' : 'validation_error', data: { document, event_count: events.length }, errors });
}
