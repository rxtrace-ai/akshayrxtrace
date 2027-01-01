import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, phase1ScanContext, canUsePlant, canUseLine, hasPermission, getCurrentUserRole, canAccessGenerationBatch } from '@/lib/phase1/auth';
import { isEveryPalletHierarchyComplete, isShipmentHierarchyComplete } from '@/lib/traceability/shipment';
import { invalidPalletProductIds, shipmentLotIdentityKey, shipmentProductIdentityKey, validateShipmentHierarchy, type ShipmentContentSnapshot, type ShipmentSkuBatch } from '@/lib/traceability/shipment-documents';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';
import { KENYA_DEFAULT_PROFILE, validateKenyaBatch } from '@/lib/compliance/kenya';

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

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view') && !hasPermission(context, 'shipment.create') && !hasPermission(context, 'shipment.receive') && !hasPermission(context, 'shipment.dispatch')) return NextResponse.json({ success: false, errors: ['Your role cannot view shipment records.'] }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const selectedPlantId = params.get('plant_id');
  const selectedLineId = params.get('production_line_id');
  const shipmentNumber = params.get('shipment_number')?.trim() || '';
  if (shipmentNumber.length > 120) return NextResponse.json({ success: false, errors: ['Shipment number is too long.'] }, { status: 400 });
  if (context.handsetId && (!context.handsetPlantId || !context.handsetLineId)) return NextResponse.json({ success: false, errors: ['Assign this handset to a plant and production line before loading shipments.'] }, { status: 403 });
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ success: false, errors: ['You do not have access to this plant.'] }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ success: false, errors: ['You do not have access to this production line.'] }, { status: 403 });
  let query = getSupabaseAdmin().from('shipments')
    .select('id,company_id,plant_id,production_line_id,shipment_number,destination_name,destination_gln,shipment_date,status,created_at,shipment_pallets(pallet_id,pallets(id,sscc)),traceability_events(id,event_type,event_time,request_id)')
    .eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(200);
  if (selectedPlantId) query = query.eq('plant_id', selectedPlantId);
  if (selectedLineId) query = query.eq('production_line_id', selectedLineId);
  if (context.handsetId) query = query.eq('plant_id', context.handsetPlantId!).eq('production_line_id', context.handsetLineId!);
  if (shipmentNumber) query = query.eq('shipment_number', shipmentNumber);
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
  const destinationName = String(body?.destination_name || '').trim();
  const destinationAddress = String(body?.destination_address || '').trim();
  const invoiceReference = String(body?.invoice_reference || '').trim();
  const orderReference = String(body?.order_reference || '').trim();
  const senderName = String(body?.sender_name || '').trim();
  const senderAddress = String(body?.sender_address || '').trim();
  const requestedDate = body?.shipment_date ? String(body.shipment_date) : new Date().toISOString().slice(0, 10);
  const shipmentDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && !Number.isNaN(Date.parse(`${requestedDate}T00:00:00.000Z`)) ? requestedDate : '';
  const rawPalletIds = Array.isArray(body?.pallet_ids) ? body.pallet_ids.map((id: unknown) => String(id)) : [];
  const palletIds: string[] = Array.from(new Set<string>(rawPalletIds as string[])).sort();
  const requestedPlantId = body?.plant_id ? String(body.plant_id) : null;
  const requestedLineId = body?.production_line_id ? String(body.production_line_id) : null;
  const resolvedScope = await resolveOperationalContext(req, { plantId: requestedPlantId, lineId: requestedLineId, requirePlant: true, requireLine: true });
  if (!resolvedScope.operationalContext) return resolvedScope.response!;
  const plantId = resolvedScope.operationalContext.plantId;
  const productionLineId = resolvedScope.operationalContext.lineId;
  if (!requestId || requestId.length > 120 || !destinationName || destinationName.length > 200 || !destinationAddress || destinationAddress.length > 500 || invoiceReference.length > 120 || orderReference.length > 120 || senderName.length > 200 || senderAddress.length > 500 || !shipmentDate || !palletIds.length || palletIds.length > 500 || rawPalletIds.length !== palletIds.length) {
    return NextResponse.json({ success: false, errors: ['Request ID, shipment date, receiver name and destination address are required; text fields must be within their length limits'] }, { status: 400 });
  }
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ success: false, errors: ['Plant access denied'] }, { status: 403 });
  if (!productionLineId || !await canUseLine(context, plantId, productionLineId)) return NextResponse.json({ success: false, errors: ['Select a permitted source plant and production line'] }, { status: 403 });

  const countryCode = body?.country_code ? String(body.country_code).toUpperCase() : null;
  const profileKey = body?.profile_key ? String(body.profile_key) : null;
  const destinationGln = body?.destination_gln ? String(body.destination_gln) : null;
  const requestHash = createHash('sha256').update(JSON.stringify({ destinationName, destinationAddress, destinationGln, invoiceReference, orderReference, senderName, senderAddress, shipmentDate, plantId, productionLineId, countryCode, profileKey, palletIds })).digest('hex');
  const admin = getSupabaseAdmin();
  const { data: replay, error: replayError } = await admin.from('shipments').select('*,shipment_pallets(pallet_id,pallets(sscc))')
    .eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (replayError) return NextResponse.json({ success: false, errors: ['Unable to check shipment request'] }, { status: 500 });
  if (replay) {
    if (replay.request_hash !== requestHash) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Request ID was already used with different shipment details'] }, { status: 409 });
    const linkedIds = new Set((replay.shipment_pallets || []).map((item: any) => item.pallet_id));
    if (linkedIds.size !== palletIds.length || palletIds.some((id) => !linkedIds.has(id))) return NextResponse.json({ success: false, requestId, status: 'reconciliation_required', data: { shipmentId: replay.id, linkedPalletCount: linkedIds.size }, errors: ['Shipment request exists with an incomplete pallet link set; reconcile the existing shipment before retrying'] }, { status: 503 });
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

  const { data: cartons, error: cartonError } = await loadAllRows((from, to) => admin.from('cartons').select('id,sscc,pallet_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('pallet_id', palletIds).range(from, to));
  if (cartonError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate pallet hierarchy'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxError } = cartonIds.length
    ? await loadAllRows((from, to) => admin.from('boxes').select('id,sscc,carton_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('carton_id', cartonIds).range(from, to))
    : { data: [], error: null };
  if (boxError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate carton hierarchy'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitError } = boxIds.length
    ? await loadAllRows((from, to) => admin.from('labels_units').select('id,box_id,sku_id,unit_sku_master_id,gtin,batch,mfd,expiry').eq('company_id', context.companyId).in('box_id', boxIds).range(from, to))
    : { data: [], error: null };
  if (unitError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to validate unit hierarchy'] }, { status: 500 });
  const boxesByCarton = new Map<string, any[]>();
  const unitsByBox = new Map<string, any[]>();
  const cartonsByPallet = new Map<string, any[]>();
  for (const carton of cartons || []) cartonsByPallet.set(String(carton.pallet_id), [...(cartonsByPallet.get(String(carton.pallet_id)) || []), carton]);
  for (const box of boxes || []) boxesByCarton.set(String(box.carton_id), [...(boxesByCarton.get(String(box.carton_id)) || []), box]);
  for (const unit of units || []) unitsByBox.set(String(unit.box_id), [...(unitsByBox.get(String(unit.box_id)) || []), unit]);
  const hierarchyIssues = validateShipmentHierarchy({ palletIds, cartons: cartons || [], boxes: boxes || [], units: units || [] });
  if (hierarchyIssues.length) return NextResponse.json({ success: false, requestId, status: 'incomplete', data: { hierarchy_issues: hierarchyIssues }, errors: [...new Set(hierarchyIssues.map((item) => item.message))] }, { status: 422 });

  const countsByPallet = new Map<string, { cartons: number; boxes: number; units: number }>();
  for (const palletId of palletIds) countsByPallet.set(String(palletId), { cartons: 0, boxes: 0, units: 0 });
  for (const carton of cartons || []) {
    const current = countsByPallet.get(String(carton.pallet_id));
    if (!current) continue;
    current.cartons += 1;
    for (const box of boxesByCarton.get(String(carton.id)) || []) { current.boxes += 1; current.units += (unitsByBox.get(String(box.id)) || []).length; }
  }
  const productKeysByPallet = new Map<string, Set<string>>();
  const lotKeysByPallet = new Map<string, Set<string>>();
  for (const palletId of palletIds) productKeysByPallet.set(palletId, new Set());
  const addProductKey = (palletId: string, item: any) => productKeysByPallet.get(palletId)?.add(shipmentProductIdentityKey(item));
  for (const pallet of pallets || []) addProductKey(String(pallet.id), pallet);
  for (const carton of cartons || []) {
    const palletId = String(carton.pallet_id); addProductKey(palletId, carton);
    for (const box of boxesByCarton.get(String(carton.id)) || []) {
      addProductKey(palletId, box);
      for (const unit of unitsByBox.get(String(box.id)) || []) {
        addProductKey(palletId, unit);
        const lots = lotKeysByPallet.get(palletId) || new Set<string>();
        lots.add(shipmentLotIdentityKey(unit)); lotKeysByPallet.set(palletId, lots);
      }
    }
  }
  const incompatiblePalletIds = invalidPalletProductIds(productKeysByPallet, lotKeysByPallet);
  if (incompatiblePalletIds.length) return NextResponse.json({ success: false, requestId, status: 'incompatible', data: { pallet_ids: incompatiblePalletIds }, errors: ['Each pallet must contain exactly one linked SKU and one GTIN, batch, manufacturing date, and expiry combination. Different pallets may contain different SKUs and batches.'] }, { status: 422 });
  const totals = [...countsByPallet.values()].reduce((sum, current) => ({ cartons: sum.cartons + current.cartons, boxes: sum.boxes + current.boxes, units: sum.units + current.units }), { cartons: 0, boxes: 0, units: 0 });
  const counts = { pallets: pallets?.length || 0, ...totals };
  if (!isShipmentHierarchyComplete(counts) || !isEveryPalletHierarchyComplete(countsByPallet)) return NextResponse.json({ success: false, requestId, status: 'incomplete', data: { counts }, errors: ['Every selected pallet must contain at least one carton, box, and unit'] }, { status: 422 });

  if (countryCode === 'KE') {
    let profileQuery = admin.from('company_compliance_profiles').select('config,enabled,profile_key').eq('company_id', context.companyId).eq('country_code', 'KE');
    if (profileKey) profileQuery = profileQuery.eq('profile_key', profileKey);
    const { data: storedProfile, error: profileError } = await profileQuery.order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (profileError) return NextResponse.json({ success: false, requestId, errors: ['Unable to load the market compliance profile'] }, { status: 500 });
    const marketProfile = storedProfile?.config ? { ...KENYA_DEFAULT_PROFILE, ...(storedProfile.config as Record<string, any>), active: storedProfile.enabled !== false } : KENYA_DEFAULT_PROFILE;
    for (const pallet of pallets || []) {
      const palletUnits = (cartonsByPallet.get(String(pallet.id)) || []).flatMap((carton: any) => (boxesByCarton.get(String(carton.id)) || []).flatMap((box: any) => unitsByBox.get(String(box.id)) || []));
      const first = palletUnits[0];
      const marketErrors = validateKenyaBatch(marketProfile, { gtin: String(first?.gtin || ''), batch: String(first?.batch || ''), mfd: first?.mfd || null, expiry: String(first?.expiry || ''), productRegistration: marketProfile.identifiers?.productRegistration });
      if (marketErrors.length) return NextResponse.json({ success: false, requestId, status: 'market_validation_failed', data: { pallet_id: pallet.id, errors: marketErrors }, errors: [`Pallet ${pallet.sscc} failed the ${marketProfile.profileId} market checks`] }, { status: 422 });
    }
  }

  const [companyResult, plantResult, lineResult] = await Promise.all([
    admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle(),
    admin.from('plants').select('name,street_address,city_state').eq('company_id', context.companyId).eq('id', plantId).maybeSingle(),
    admin.from('plant_production_lines').select('name').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', productionLineId).maybeSingle(),
  ]);
  if (companyResult.error || plantResult.error || lineResult.error || !plantResult.data || !lineResult.data) return NextResponse.json({ success: false, requestId, errors: ['Unable to load shipment sender and origin details'] }, { status: 500 });
  const skuIds = [...new Set([...(pallets || []), ...(cartons || []), ...(boxes || []), ...(units || [])].map((item: any) => item.sku_id).filter(Boolean).map(String))];
  const { data: skus, error: skuError } = skuIds.length ? await admin.from('skus').select('id,sku_code,sku_name').eq('company_id', context.companyId).in('id', skuIds) : { data: [], error: null };
  if (skuError) return NextResponse.json({ success: false, requestId, errors: ['Unable to load SKU names for the shipment snapshot'] }, { status: 500 });
  const skuById = new Map((skus || []).map((sku: any) => [String(sku.id), sku]));
  const unitSkuMasterIds = [...new Set((units || []).map((unit: any) => unit.unit_sku_master_id).filter(Boolean).map(String))];
  const { data: unitSkuMasters, error: unitSkuMasterError } = unitSkuMasterIds.length
    ? await admin.from('unit_sku_master').select('id,sku_code').eq('company_id', context.companyId).in('id', unitSkuMasterIds)
    : { data: [], error: null };
  if (unitSkuMasterError) return NextResponse.json({ success: false, requestId, errors: ['Unable to load SKU Master details for the shipment snapshot'] }, { status: 500 });
  const unitSkuMasterById = new Map((unitSkuMasters || []).map((master: any) => [String(master.id), master]));
  const generationBatchIdsForSnapshot = [...new Set((pallets || []).map((item: any) => item.generation_batch_id).filter(Boolean).map(String))];
  const { data: batches, error: batchSnapshotError } = generationBatchIdsForSnapshot.length ? await admin.from('code_generation_batches').select('id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot').eq('company_id', context.companyId).in('id', generationBatchIdsForSnapshot) : { data: [], error: null };
  if (batchSnapshotError) return NextResponse.json({ success: false, requestId, errors: ['Unable to load SKU batch snapshot details'] }, { status: 500 });
  const batchById = new Map((batches || []).map((item: any) => [String(item.id), item]));
  const sortedPallets = [...(pallets || [])].sort((a: any, b: any) => String(a.sscc).localeCompare(String(b.sscc)));
  const snapshotPallets: ShipmentContentSnapshot['pallets'] = sortedPallets.map((pallet: any, sequenceIndex: number) => {
    const palletSkuBatches = new Map<string, ShipmentSkuBatch>();
    const cartonSnapshot = (cartonsByPallet.get(String(pallet.id)) || []).map((carton: any) => ({
      id: String(carton.id), sscc: String(carton.sscc || ''),
      boxes: (boxesByCarton.get(String(carton.id)) || []).map((box: any) => {
        const boxUnits = unitsByBox.get(String(box.id)) || [];
        for (const unit of boxUnits) {
          const product = skuById.get(String(unit.sku_id)) as any;
          const master = unitSkuMasterById.get(String(unit.unit_sku_master_id)) as any;
          const sourceBatch = batchById.get(String(pallet.generation_batch_id)) as any;
          const key = [unit.sku_id || unit.unit_sku_master_id || '', unit.gtin || '', unit.batch || '', unit.mfd || '', unit.expiry || ''].join('|');
          const skuCode = master?.sku_code || product?.sku_code || sourceBatch?.sku_code_snapshot || null;
          const row = palletSkuBatches.get(key) || { skuId: unit.sku_id ? String(unit.sku_id) : null, skuCode, skuName: product?.sku_name || skuCode, gtin: String(unit.gtin || sourceBatch?.gtin_snapshot || ''), batch: String(unit.batch || sourceBatch?.product_batch_snapshot || ''), mfd: unit.mfd || null, expiry: String(unit.expiry || ''), units: 0 };
          row.units += 1; palletSkuBatches.set(key, row);
        }
        return { id: String(box.id), sscc: String(box.sscc || ''), unitIds: boxUnits.map((unit: any) => String(unit.id)) };
      }),
    }));
    const palletBoxes = cartonSnapshot.flatMap((carton) => carton.boxes);
    return { id: String(pallet.id), sscc: String(pallet.sscc), sequence: sequenceIndex + 1, cartons: cartonSnapshot, counts: { cartons: cartonSnapshot.length, boxes: palletBoxes.length, units: palletBoxes.reduce((sum, box) => sum + box.unitIds.length, 0) }, skuBatches: [...palletSkuBatches.values()] };
  });
  const combinedSkuBatches = new Map<string, ShipmentSkuBatch>();
  for (const pallet of snapshotPallets) for (const row of pallet.skuBatches) {
    const key = [row.skuId || row.skuCode || '', row.gtin, row.batch, row.mfd || '', row.expiry].join('|');
    const combined = combinedSkuBatches.get(key) || { ...row, units: 0 };
    combined.units += row.units; combinedSkuBatches.set(key, combined);
  }
  const snapshot: ShipmentContentSnapshot = {
    version: 1,
    shipment: { number: '', date: shipmentDate, invoiceReference: invoiceReference || null, orderReference: orderReference || null, status: 'draft' },
    company: { id: context.companyId, name: String(companyResult.data?.company_name || '') },
    sender: { name: senderName || String(companyResult.data?.company_name || ''), address: senderAddress || `${plantResult.data.street_address}, ${plantResult.data.city_state}` },
    receiver: { name: destinationName, address: destinationAddress, gln: destinationGln || null },
    origin: { plantId: String(plantId || ''), plantName: String(plantResult.data.name), lineId: String(productionLineId || ''), lineName: String(lineResult.data?.name || '') },
    counts: { pallets: snapshotPallets.length, cartons: totals.cartons, boxes: totals.boxes, units: totals.units },
    skuBatches: [...combinedSkuBatches.values()], pallets: snapshotPallets,
  };
  const { data: result, error: createError } = await admin.rpc('create_shipment_with_pallets', {
    p_company_id: context.companyId, p_plant_id: plantId, p_production_line_id: productionLineId,
    p_request_id: requestId, p_request_hash: requestHash, p_destination_name: destinationName,
    p_destination_gln: destinationGln, p_destination_address: destinationAddress,
    p_invoice_reference: invoiceReference, p_order_reference: orderReference, p_shipment_date: shipmentDate,
    p_country_code: countryCode, p_profile_key: profileKey, p_created_by: context.userId,
    p_pallet_ids: palletIds, p_content_snapshot: snapshot,
  });
  if (createError) {
    if (createError.message.includes('SHIPMENT_IDEMPOTENCY_CONFLICT')) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Request ID was already used with different shipment details'] }, { status: 409 });
    if (createError.message.includes('SHIPMENT_PALLET_ALREADY_ASSIGNED')) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['A selected pallet was assigned to another shipment while this request was being processed'] }, { status: 409 });
    if (createError.message.includes('SHIPMENT_PALLET_UNAVAILABLE')) return NextResponse.json({ success: false, requestId, status: 'rejected', errors: ['One or more pallets became unavailable before assignment'] }, { status: 409 });
    if (createError.message.includes('SHIPMENT_HIERARCHY_CHANGED')) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['A selected pallet hierarchy changed while this shipment was being prepared. Refresh the shipment contents and retry.'] }, { status: 409 });
    return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to create shipment atomically'] }, { status: 500 });
  }
  const rpcResult = result as { duplicate?: boolean; shipment?: Record<string, unknown> };
  const shipment = rpcResult?.shipment;
  if (!shipment?.id) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Shipment RPC returned an invalid response'] }, { status: 500 });
  return NextResponse.json({ success: true, requestId, status: String(shipment.status || 'draft'), duplicate: Boolean(rpcResult.duplicate), data: { ...shipment, counts, content_snapshot: (shipment.content_snapshot as ShipmentContentSnapshot) || snapshot }, errors: [] }, { status: rpcResult.duplicate ? 200 : 201 });
}
