import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant, canUseLine, hasPermission } from '@/lib/phase1/auth';
import { receivingEvent, shippingEvent } from '@/lib/traceability/shipment';

export const runtime = 'nodejs';

export async function POST(req: Request, { params }: { params: Promise<{ shipmentId: string; transition: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  const { shipmentId, transition } = await params;
  if (!['dispatch', 'receive'].includes(transition)) return NextResponse.json({ success: false, errors: ['Unknown shipment transition'] }, { status: 404 });
  const permission = transition === 'dispatch' ? 'shipment.dispatch' : 'shipment.receive';
  if (!hasPermission(context, permission)) return NextResponse.json({ success: false, errors: ['Your role cannot perform this shipment action. Ask a company or plant manager for access.'] }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, errors: ['Invalid JSON body'] }, { status: 400 }); }
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  if (!requestId || requestId.length > 120) return NextResponse.json({ success: false, errors: ['A request ID is required'] }, { status: 400 });

  const admin = getSupabaseAdmin();
  const { data: shipment, error } = await admin.from('shipments')
    .select('id,company_id,plant_id,production_line_id,shipment_number,destination_name,destination_gln,country_code,profile_key,status,shipment_pallets(pallets(id,sscc))')
    .eq('id', shipmentId).eq('company_id', context.companyId).maybeSingle();
  if (error || !shipment) return NextResponse.json({ success: false, requestId, status: 'not_found', errors: ['Shipment not found'] }, { status: 404 });
  if (!await canUsePlant(context, shipment.plant_id)) return NextResponse.json({ success: false, requestId, status: 'forbidden', errors: ['Plant access denied'] }, { status: 403 });
  if (context.handsetId && (!context.handsetPlantId || !context.handsetLineId || shipment.plant_id !== context.handsetPlantId || shipment.production_line_id !== context.handsetLineId)) return NextResponse.json({ success: false, requestId, status: 'forbidden', errors: ['Shipment is outside this handset production-line assignment.'] }, { status: 403 });
  if (shipment.production_line_id && !await canUseLine(context, shipment.plant_id, shipment.production_line_id)) return NextResponse.json({ success: false, requestId, status: 'forbidden', errors: ['Production line access denied'] }, { status: 403 });
  const palletSsccs = (shipment.shipment_pallets || []).map((link: any) => String(link.pallets?.sscc || '')).filter(Boolean);
  if (!palletSsccs.length) return NextResponse.json({ success: false, requestId, status: 'incomplete', errors: ['Shipment has no linked pallets'] }, { status: 422 });
  if (context.handsetId) {
    const scanned = Array.isArray(body?.scanned_pallet_ssccs) ? body.scanned_pallet_ssccs.map((code: unknown) => String(code || '').trim()).filter(Boolean) : [];
    const expectedSet = new Set(palletSsccs);
    const scannedSet = new Set(scanned);
    const missing = palletSsccs.filter((code: string) => !scannedSet.has(code));
    const unexpected = scanned.filter((code: string) => !expectedSet.has(code));
    if (scanned.length !== scannedSet.size || missing.length || unexpected.length) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { expected_count: palletSsccs.length, scanned_count: scannedSet.size, missing, unexpected }, errors: ['Scan and reconcile every manifest pallet SSCC before confirming this shipment transition.'] }, { status: 409 });
  }
  const eventTime = new Date().toISOString();
  let payload;
  try {
    payload = transition === 'dispatch'
      ? shippingEvent({ eventTime, shipmentNumber: shipment.shipment_number, requestId, companyId: context.companyId, palletSsccs, destinationName: shipment.destination_name, destinationGln: shipment.destination_gln, countryCode: shipment.country_code, profileKey: shipment.profile_key })
      : receivingEvent({ eventTime, requestId, companyId: context.companyId, palletSsccs, destinationGln: shipment.destination_gln });
  } catch (eventError) {
    return NextResponse.json({ success: false, requestId, status: 'validation_error', errors: [eventError instanceof Error ? eventError.message : 'Unable to build trace event'] }, { status: 422 });
  }
  const { data, error: transitionError } = await admin.rpc('transition_shipment_with_event', {
    p_company_id: context.companyId,
    p_shipment_id: shipmentId,
    p_transition: transition,
    p_request_id: requestId,
    p_event_payload: payload,
    p_actor_id: context.userId,
    p_event_time: eventTime,
  });
  if (transitionError) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['Shipment could not be transitioned from its current state'] }, { status: 409 });
  return NextResponse.json({ success: true, requestId, status: (data as any)?.status || (transition === 'dispatch' ? 'dispatched' : 'received'), data, errors: [] });
}
