import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';
import { aggregationEvent, commissioningEvent, createEpcisDocument, gs1DigitalLink, validateEpcisEvents, type EpcisEvent } from '@/lib/epcis/v2';

export const runtime = 'nodejs';

function csvCell(value: unknown) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const url = new URL(req.url);
  const format = url.searchParams.get('format') || 'json';
  const batch = url.searchParams.get('batch')?.trim() || '';
  const shipmentId = url.searchParams.get('shipment_id')?.trim() || '';
  if (!batch && !shipmentId) return NextResponse.json({ success: false, errors: ['batch or shipment_id is required'] }, { status: 400 });
  if (!['json', 'csv'].includes(format)) return NextResponse.json({ success: false, errors: ['format must be json or csv'] }, { status: 400 });

  const admin = getSupabaseAdmin();
  const events: EpcisEvent[] = [];
  const recordErrors: Array<{ index: number; message: string }> = [];
  if (batch) {
    const { data: labels, error } = await admin.from('labels_units')
      .select('id,gtin,serial,batch,expiry,created_at,generation_batch_id')
      .eq('company_id', context.companyId).eq('batch', batch).not('gtin', 'is', null)
      .order('created_at', { ascending: true }).limit(1000);
    if (error) return NextResponse.json({ success: false, errors: ['Unable to load company batch for export'] }, { status: 500 });
    const batchIds = [...new Set((labels || []).map((row: any) => row.generation_batch_id).filter(Boolean))];
    const { data: generationBatches } = batchIds.length
      ? await admin.from('code_generation_batches').select('id,request_id,meta').eq('company_id', context.companyId).in('id', batchIds)
      : { data: [] };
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
    const { data: sessions, error: sessionError } = await admin.from('aggregation_sessions')
      .select('id,parent_code,created_at,expected_batch').eq('company_id', context.companyId).eq('status', 'reconciled').eq('expected_batch', batch).limit(500);
    if (sessionError) return NextResponse.json({ success: false, errors: ['Unable to load reconciled aggregation history'] }, { status: 500 });
    const sessionIds = (sessions || []).map((session: any) => session.id);
    const { data: scans, error: scanError } = sessionIds.length
      ? await admin.from('aggregation_scan_events').select('session_id,code,packaging_level,scanned_at,scan_status').eq('company_id', context.companyId).in('session_id', sessionIds).eq('scan_status', 'accepted')
      : { data: [], error: null };
    if (scanError) return NextResponse.json({ success: false, errors: ['Unable to load aggregation scan history'] }, { status: 500 });
    const unitSerials = [...new Set((scans || []).filter((scan: any) => scan.packaging_level === 'unit').map((scan: any) => scan.code))];
    const { data: unitLabels, error: unitError } = unitSerials.length
      ? await admin.from('labels_units').select('serial,gtin').eq('company_id', context.companyId).in('serial', unitSerials)
      : { data: [], error: null };
    if (unitError) return NextResponse.json({ success: false, errors: ['Unable to resolve aggregated unit identities'] }, { status: 500 });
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
  }
  if (shipmentId) {
    const { data: shipment, error: shipmentError } = await admin.from('shipments').select('id,plant_id,shipment_number')
      .eq('company_id', context.companyId).eq('id', shipmentId).maybeSingle();
    if (shipmentError || !shipment) return NextResponse.json({ success: false, errors: ['Shipment not found'] }, { status: 404 });
    const { data: records, error } = await admin.from('traceability_events').select('payload')
      .eq('company_id', context.companyId).eq('shipment_id', shipmentId).order('event_time', { ascending: true });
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
    const lines = ['eventType,eventTime,businessStep,disposition,epcList,requestId,batch,expiry'];
    for (const event of events) {
      const epcs = Array.isArray(event.epcList) ? event.epcList.join('|') : Array.isArray(event.childEPCs) ? event.childEPCs.join('|') : '';
      const ilmd = (event.ilmd || {}) as Record<string, unknown>;
      lines.push([event.type, event.eventTime, event.bizStep, event.disposition, epcs, event['rxtrace:requestId'], ilmd.lotNumber, ilmd.itemExpirationDate].map(csvCell).join(','));
    }
    return new Response(lines.join('\r\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="rxtrace-epcis-reconciliation.csv"' } });
  }
  const document = createEpcisDocument(events);
  return NextResponse.json({ success: validation.valid && recordErrors.length === 0, requestId: crypto.randomUUID(), status: validation.valid && recordErrors.length === 0 ? 'ready' : 'validation_error', data: { document, event_count: events.length }, errors });
}
