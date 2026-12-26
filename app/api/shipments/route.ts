import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';
import { isShipmentHierarchyComplete } from '@/lib/traceability/shipment';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('shipments')
    .select('*,shipment_pallets(pallet_id,pallets(id,sscc)),traceability_events(id,event_type,event_time,request_id)')
    .eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(200);
  if (error) return NextResponse.json({ success: false, errors: ['Unable to load shipments'] }, { status: 500 });
  return NextResponse.json({ success: true, data: { items: data || [] }, errors: [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, errors: ['Invalid JSON body'] }, { status: 400 }); }
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const shipmentNumber = String(body?.shipment_number || '').trim();
  const destinationName = String(body?.destination_name || '').trim();
  const rawPalletIds = Array.isArray(body?.pallet_ids) ? body.pallet_ids.map((id: unknown) => String(id)) : [];
  const palletIds = [...new Set(rawPalletIds)].sort();
  const plantId = body?.plant_id ? String(body.plant_id) : null;
  if (!requestId || requestId.length > 120 || !shipmentNumber || shipmentNumber.length > 120 || !destinationName || destinationName.length > 200 || !palletIds.length || palletIds.length > 500 || rawPalletIds.length !== palletIds.length) {
    return NextResponse.json({ success: false, errors: ['Request ID, shipment number, destination and unique pallet IDs are required'] }, { status: 400 });
  }
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ success: false, errors: ['Plant access denied'] }, { status: 403 });

  const countryCode = body?.country_code ? String(body.country_code).toUpperCase() : null;
  const profileKey = body?.profile_key ? String(body.profile_key) : null;
  const destinationGln = body?.destination_gln ? String(body.destination_gln) : null;
  const requestHash = createHash('sha256').update(JSON.stringify({ shipmentNumber, destinationName, destinationGln, plantId, countryCode, profileKey, palletIds })).digest('hex');
  const admin = getSupabaseAdmin();
  const { data: replay, error: replayError } = await admin.from('shipments').select('*,shipment_pallets(pallet_id)')
    .eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (replayError) return NextResponse.json({ success: false, errors: ['Unable to check shipment request'] }, { status: 500 });
  if (replay) {
    if (replay.request_hash !== requestHash) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Request ID was already used with different shipment details'] }, { status: 409 });
    const linkedIds = new Set((replay.shipment_pallets || []).map((item: any) => item.pallet_id));
    const missingIds = palletIds.filter((id) => !linkedIds.has(id));
    if (missingIds.length) {
      const { error: relinkError } = await admin.from('shipment_pallets').insert(missingIds.map((palletId) => ({ company_id: context.companyId, shipment_id: replay.id, pallet_id: palletId })));
      if (relinkError) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: replay.id, linkedPalletCount: linkedIds.size }, errors: ['Shipment request exists; pallet linking still needs reconciliation'] }, { status: 503 });
    }
    return NextResponse.json({ success: true, requestId, status: replay.status, data: replay, errors: [] });
  }

  const { data: pallets, error: palletError } = await admin.from('pallets').select('id,sscc').eq('company_id', context.companyId).in('id', palletIds);
  if (palletError || (pallets || []).length !== palletIds.length) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['One or more pallets are unavailable in this company'] }, { status: 400 });
  const { data: alreadyAssigned, error: assignmentError } = await admin.from('shipment_pallets').select('pallet_id').eq('company_id', context.companyId).in('pallet_id', palletIds).is('released_at', null);
  if (assignmentError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to verify pallet assignment'] }, { status: 500 });
  if (alreadyAssigned?.length) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['A selected pallet is already assigned to a shipment'] }, { status: 409 });

  const { data: cartons, error: cartonError } = await admin.from('cartons').select('id').eq('company_id', context.companyId).in('pallet_id', palletIds);
  if (cartonError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate pallet hierarchy'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxError } = cartonIds.length
    ? await admin.from('boxes').select('id').eq('company_id', context.companyId).in('carton_id', cartonIds)
    : { data: [], error: null };
  if (boxError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate carton hierarchy'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { count: unitCount, error: unitError } = boxIds.length
    ? await admin.from('labels_units').select('id', { count: 'exact', head: true }).eq('company_id', context.companyId).in('box_id', boxIds)
    : { count: 0, error: null };
  if (unitError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate unit hierarchy'] }, { status: 500 });
  const counts = { pallets: pallets?.length || 0, cartons: cartonIds.length, boxes: boxIds.length, units: unitCount || 0 };
  if (!isShipmentHierarchyComplete(counts)) return NextResponse.json({ success: false, requestId, status: 'incomplete', data: { counts }, errors: ['Every shipment must contain a complete pallet → carton → box → unit hierarchy'] }, { status: 422 });

  const { data: shipment, error: insertError } = await admin.from('shipments').insert({
    company_id: context.companyId, plant_id: plantId, shipment_number: shipmentNumber,
    request_id: requestId, request_hash: requestHash, destination_name: destinationName,
    destination_gln: destinationGln, country_code: countryCode, profile_key: profileKey, created_by: context.userId,
  }).select('*').single();
  if (insertError) {
    if (insertError.code === '23505') return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Shipment number or request ID is already in use; refresh shipment history before retrying'] }, { status: 409 });
    return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to create shipment'] }, { status: 500 });
  }
  const { error: linkError } = await admin.from('shipment_pallets').insert(palletIds.map((palletId) => ({ company_id: context.companyId, shipment_id: shipment.id, pallet_id: palletId })));
  if (linkError) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: shipment.id }, errors: ['Shipment was created but pallet linking needs reconciliation'] }, { status: 500 });
  return NextResponse.json({ success: true, requestId, status: 'draft', data: { ...shipment, counts }, errors: [] }, { status: 201 });
}
