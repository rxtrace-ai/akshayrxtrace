import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, canUseLine, hasPermission, getCurrentUserRole, canAccessGenerationBatch } from '@/lib/phase1/auth';
import { isEveryPalletHierarchyComplete, isShipmentHierarchyComplete } from '@/lib/traceability/shipment';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';

export const runtime = 'nodejs';

async function loadAllRows(makeQuery: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await makeQuery(offset, offset + 999);
    if (error) return { data: null, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < 1000) return { data: rows, error: null };
  }
}

async function attachHierarchyTraceEvents(admin: ReturnType<typeof getSupabaseAdmin>, companyId: string, shipmentId: string, palletIds: string[], palletSsccs: string[]) {
  const { data: cartons, error: cartonError } = await loadAllRows((from, to) => admin.from('cartons').select('id,sscc').eq('company_id', companyId).in('pallet_id', palletIds).range(from, to));
  if (cartonError) return false;
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxError } = cartonIds.length
    ? await loadAllRows((from, to) => admin.from('boxes').select('id,sscc').eq('company_id', companyId).in('carton_id', cartonIds).range(from, to))
    : { data: [], error: null };
  if (boxError) return false;
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitError } = boxIds.length
    ? await loadAllRows((from, to) => admin.from('labels_units').select('generation_batch_id').eq('company_id', companyId).in('box_id', boxIds).range(from, to))
    : { data: [], error: null };
  if (unitError) return false;
  const ssccs = [...new Set([...palletSsccs, ...(cartons || []).map((item: any) => item.sscc), ...(boxes || []).map((item: any) => item.sscc)].filter(Boolean))];
  for (const sscc of ssccs) {
    const { error } = await admin.from('traceability_events').update({ shipment_id: shipmentId }).eq('company_id', companyId).eq('event_type', 'aggregation').contains('payload', { 'rxtrace:parentCode': sscc });
    if (error) return false;
  }
  const batchIds = [...new Set((units || []).map((unit: any) => unit.generation_batch_id).filter(Boolean))];
  if (batchIds.length) {
    const requestIds = batchIds.map((id) => `unit-commissioning:${id}`);
    const { error } = await admin.from('traceability_events').update({ shipment_id: shipmentId }).eq('company_id', companyId).eq('event_type', 'commissioning').in('request_id', requestIds);
    if (error) return false;
  }
  return true;
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view') && !hasPermission(context, 'shipment.create')) return NextResponse.json({ success: false, errors: ['Your role cannot view shipment records.'] }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const selectedPlantId = params.get('plant_id');
  const selectedLineId = params.get('production_line_id');
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ success: false, errors: ['You do not have access to this plant.'] }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ success: false, errors: ['You do not have access to this production line.'] }, { status: 403 });
  let query = getSupabaseAdmin().from('shipments')
    .select('*,shipment_pallets(pallet_id,pallets(id,sscc)),traceability_events(id,event_type,event_time,request_id)')
    .eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(200);
  if (selectedPlantId) query = query.eq('plant_id', selectedPlantId);
  if (selectedLineId) query = query.eq('production_line_id', selectedLineId);
  const { data, error } = await query;
  if (error) return NextResponse.json({ success: false, errors: ['Unable to load shipments'] }, { status: 500 });
  const items: any[] = [];
  const role = getCurrentUserRole(context);
  for (const item of data || []) if (await canUsePlant(context, item.plant_id) && (role !== 'line_supervisor' || Boolean(item.production_line_id)) && (!item.production_line_id || await canUseLine(context, item.plant_id, item.production_line_id))) items.push(item);
  return NextResponse.json({ success: true, data: { items }, errors: [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'shipment.create')) return NextResponse.json({ success: false, errors: ['Your role cannot create shipments. Ask a company or plant manager for access.'] }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, errors: ['Invalid JSON body'] }, { status: 400 }); }
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const shipmentNumber = String(body?.shipment_number || '').trim();
  const destinationName = String(body?.destination_name || '').trim();
  const rawPalletIds = Array.isArray(body?.pallet_ids) ? body.pallet_ids.map((id: unknown) => String(id)) : [];
  const palletIds: string[] = Array.from(new Set<string>(rawPalletIds as string[])).sort();
  const requestedPlantId = body?.plant_id ? String(body.plant_id) : null;
  const requestedLineId = body?.production_line_id ? String(body.production_line_id) : null;
  const resolvedScope = await resolveOperationalContext(req, { plantId: requestedPlantId, lineId: requestedLineId, requirePlant: true, requireLine: true });
  if (!resolvedScope.operationalContext) return resolvedScope.response!;
  const plantId = resolvedScope.operationalContext.plantId;
  const productionLineId = resolvedScope.operationalContext.lineId;
  if (!requestId || requestId.length > 120 || !shipmentNumber || shipmentNumber.length > 120 || !destinationName || destinationName.length > 200 || !palletIds.length || palletIds.length > 500 || rawPalletIds.length !== palletIds.length) {
    return NextResponse.json({ success: false, errors: ['Request ID, shipment number, destination and unique pallet IDs are required'] }, { status: 400 });
  }
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ success: false, errors: ['Plant access denied'] }, { status: 403 });
  if (!productionLineId || !await canUseLine(context, plantId, productionLineId)) return NextResponse.json({ success: false, errors: ['Select a permitted source plant and production line'] }, { status: 403 });

  const countryCode = body?.country_code ? String(body.country_code).toUpperCase() : null;
  const profileKey = body?.profile_key ? String(body.profile_key) : null;
  const destinationGln = body?.destination_gln ? String(body.destination_gln) : null;
  const requestHash = createHash('sha256').update(JSON.stringify({ shipmentNumber, destinationName, destinationGln, plantId, productionLineId, countryCode, profileKey, palletIds })).digest('hex');
  const admin = getSupabaseAdmin();
  const { data: replay, error: replayError } = await admin.from('shipments').select('*,shipment_pallets(pallet_id,pallets(sscc))')
    .eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (replayError) return NextResponse.json({ success: false, errors: ['Unable to check shipment request'] }, { status: 500 });
  if (replay) {
    if (replay.request_hash !== requestHash) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Request ID was already used with different shipment details'] }, { status: 409 });
    const linkedIds = new Set((replay.shipment_pallets || []).map((item: any) => item.pallet_id));
    if (linkedIds.size !== palletIds.length || palletIds.some((id) => !linkedIds.has(id))) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: replay.id, linkedPalletCount: linkedIds.size }, errors: ['Shipment request exists with an incomplete pallet link set; reconcile the existing shipment before retrying'] }, { status: 503 });
    const ssccs: string[] = ((replay.shipment_pallets || []) as any[]).map((item): string => String(item.pallets?.sscc || '')).filter((value) => Boolean(value));
    if (!await attachHierarchyTraceEvents(admin, context.companyId, replay.id, palletIds, ssccs)) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: replay.id }, errors: ['Shipment links exist; trace events still need reconciliation'] }, { status: 503 });
    return NextResponse.json({ success: true, requestId, status: replay.status, data: replay, errors: [] });
  }

  const { data: pallets, error: palletError } = await admin.from('pallets').select('id,sscc,sku_id,unit_sku_master_id,generation_batch_id').eq('company_id', context.companyId).in('id', palletIds);
  if (palletError || (pallets || []).length !== palletIds.length) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['One or more pallets are unavailable in this company'] }, { status: 400 });
  if ((pallets || []).some((pallet: any) => !pallet.generation_batch_id)) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['One or more pallets do not have a verified production-line assignment'] }, { status: 403 });
  const generationBatchIds = [...new Set((pallets || []).map((pallet: any) => pallet.generation_batch_id).filter(Boolean).map(String))];
  const { data: generationBatches, error: generationBatchError } = await admin.from('code_generation_batches').select('id,company_id,plant_id,production_line_id').eq('company_id', context.companyId).in('id', generationBatchIds);
  if (generationBatchError || (generationBatches || []).length !== generationBatchIds.length) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to verify pallet production-line assignments'] }, { status: 500 });
  for (const batch of generationBatches || []) {
    if ((batch.plant_id && batch.plant_id !== plantId) || !await canAccessGenerationBatch(context, batch)) return NextResponse.json({ success: false, requestId, status: 'forbidden', errors: ['You do not have access to one or more selected pallets.'] }, { status: 403 });
  }
  const { data: alreadyAssigned, error: assignmentError } = await admin.from('shipment_pallets').select('pallet_id').eq('company_id', context.companyId).in('pallet_id', palletIds).is('released_at', null);
  if (assignmentError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to verify pallet assignment'] }, { status: 500 });
  if (alreadyAssigned?.length) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['A selected pallet is already assigned to a shipment'] }, { status: 409 });

  const { data: cartons, error: cartonError } = await loadAllRows((from, to) => admin.from('cartons').select('id,pallet_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('pallet_id', palletIds).range(from, to));
  if (cartonError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate pallet hierarchy'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxError } = cartonIds.length
    ? await loadAllRows((from, to) => admin.from('boxes').select('id,carton_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('carton_id', cartonIds).range(from, to))
    : { data: [], error: null };
  if (boxError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate carton hierarchy'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitError } = boxIds.length
    ? await loadAllRows((from, to) => admin.from('labels_units').select('id,box_id,sku_id,unit_sku_master_id,gtin,batch,expiry').eq('company_id', context.companyId).in('box_id', boxIds).range(from, to))
    : { data: [], error: null };
  if (unitError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate unit hierarchy'] }, { status: 500 });
  const boxesByCarton = new Map<string, any[]>();
  for (const box of boxes || []) {
    const cartonId = String(box.carton_id);
    const list = boxesByCarton.get(cartonId) || [];
    list.push(box);
    boxesByCarton.set(cartonId, list);
  }
  const unitsByBox = new Map<string, number>();
  for (const unit of units || []) {
    const boxId = String(unit.box_id);
    unitsByBox.set(boxId, (unitsByBox.get(boxId) || 0) + 1);
  }
  const countsByPallet = new Map<string, { cartons: number; boxes: number; units: number }>();
  for (const palletId of palletIds) countsByPallet.set(String(palletId), { cartons: 0, boxes: 0, units: 0 });
  for (const carton of cartons || []) {
    const current = countsByPallet.get(String(carton.pallet_id));
    if (!current) continue;
    current.cartons += 1;
    for (const box of boxesByCarton.get(String(carton.id)) || []) {
      current.boxes += 1;
      current.units += unitsByBox.get(String(box.id)) || 0;
    }
  }
  const productKeysByPallet = new Map<string, Set<string>>();
  const lotKeysByPallet = new Map<string, Set<string>>();
  for (const palletId of palletIds) productKeysByPallet.set(String(palletId), new Set());
  const addProductKey = (palletId: string, item: any) => {
    const key = item.unit_sku_master_id ? `master:${item.unit_sku_master_id}` : item.sku_id ? `sku:${item.sku_id}` : 'unlinked';
    productKeysByPallet.get(palletId)?.add(key);
  };
  for (const pallet of pallets || []) addProductKey(String(pallet.id), pallet);
  for (const carton of cartons || []) {
    const palletId = String(carton.pallet_id);
    addProductKey(palletId, carton);
    for (const box of boxesByCarton.get(String(carton.id)) || []) {
      addProductKey(palletId, box);
      for (const unit of units || []) if (String(unit.box_id) === String(box.id)) {
        addProductKey(palletId, unit);
        const lots = lotKeysByPallet.get(palletId) || new Set<string>();
        lots.add(`${unit.gtin || ''}|${unit.batch || ''}|${unit.expiry || ''}`);
        lotKeysByPallet.set(palletId, lots);
      }
    }
  }
  const allProductKeys = new Set([...productKeysByPallet.values()].flatMap((values) => [...values]));
  if (allProductKeys.has('unlinked') || allProductKeys.size !== 1 || [...lotKeysByPallet.values()].some((values) => values.size > 1)) {
    return NextResponse.json({ success: false, requestId, status: 'incompatible', errors: ['Selected pallets contain mixed or unlinked SKU, GTIN, batch, or expiry data'] }, { status: 422 });
  }
  const totals = [...countsByPallet.values()].reduce((sum, current) => ({ cartons: sum.cartons + current.cartons, boxes: sum.boxes + current.boxes, units: sum.units + current.units }), { cartons: 0, boxes: 0, units: 0 });
  const counts = { pallets: pallets?.length || 0, ...totals };
  if (!isShipmentHierarchyComplete(counts) || !isEveryPalletHierarchyComplete(countsByPallet)) return NextResponse.json({ success: false, requestId, status: 'incomplete', data: { counts, pallets: Object.fromEntries(countsByPallet) }, errors: ['Every selected pallet must contain at least one carton, box, and unit'] }, { status: 422 });

  const { data: shipment, error: insertError } = await admin.from('shipments').insert({
    company_id: context.companyId, plant_id: plantId, production_line_id: productionLineId, shipment_number: shipmentNumber,
    request_id: requestId, request_hash: requestHash, destination_name: destinationName,
    destination_gln: destinationGln, country_code: countryCode, profile_key: profileKey, created_by: context.userId,
  }).select('*').single();
  if (insertError) {
    if (insertError.code === '23505') return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Shipment number or request ID is already in use; refresh shipment history before retrying'] }, { status: 409 });
    return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to create shipment'] }, { status: 500 });
  }
  const { error: linkError } = await admin.from('shipment_pallets').insert(palletIds.map((palletId) => ({ company_id: context.companyId, shipment_id: shipment.id, pallet_id: palletId })));
  if (linkError) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: shipment.id }, errors: ['Shipment was created but pallet linking needs reconciliation'] }, { status: 500 });
  const eventLinksOk = await attachHierarchyTraceEvents(admin, context.companyId, shipment.id, palletIds, (pallets || []).map((item: any) => String(item.sscc)));
  if (!eventLinksOk) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: shipment.id }, errors: ['Shipment was created; hierarchy trace events need reconciliation'] }, { status: 503 });
  return NextResponse.json({ success: true, requestId, status: 'draft', data: { ...shipment, counts }, errors: [] }, { status: 201 });
}
