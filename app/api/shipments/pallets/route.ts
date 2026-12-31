import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';
import { invalidPalletProductIds, shipmentLotIdentityKey, shipmentProductIdentityKey, validateShipmentHierarchy } from '@/lib/traceability/shipment-documents';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view') && !hasPermission(context, 'shipment.create')) return NextResponse.json({ success: false, errors: ['Your role cannot view shipment pallets.'] }, { status: 403 });
  const admin = getSupabaseAdmin();
  const params = new URL(req.url).searchParams;
  const selectedPlantId = params.get('plant_id');
  const selectedLineId = params.get('production_line_id');
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ success: false, errors: ['You do not have access to this plant.'] }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ success: false, errors: ['You do not have access to this production line.'] }, { status: 403 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  let allowedPalletCodes: Set<string> | null = null;
  if (role !== 'company_admin') {
    allowedPalletCodes = new Set<string>();
    for (let offset = 0; ; offset += 1000) {
      const { data: events, error: eventError } = await admin.from('traceability_events').select('payload,production_line_id')
        .eq('company_id', context.companyId).eq('event_type', 'aggregation').order('event_time', { ascending: false }).range(offset, offset + 999);
      if (eventError) return NextResponse.json({ success: false, errors: ['Unable to verify pallet production-line assignments'] }, { status: 500 });
      for (const event of events || []) {
        const payload = event.payload as Record<string, unknown> | null;
        const plantId = typeof payload?.['rxtrace:plantId'] === 'string' ? String(payload['rxtrace:plantId']) : '';
        const lineId = event.production_line_id ? String(event.production_line_id) : '';
        const parentCode = typeof payload?.['rxtrace:parentCode'] === 'string' ? String(payload['rxtrace:parentCode']) : '';
        if (parentCode && plantId && lineId && await canUseLine(context, plantId, lineId)) allowedPalletCodes.add(parentCode);
      }
      if (!events || events.length < 1000) break;
    }
  }
  let palletQuery = admin.from('pallets').select('id,sscc,sku_id,unit_sku_master_id,created_at,plant_id,production_line_id').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500);
  if (selectedPlantId) palletQuery = palletQuery.eq('plant_id', selectedPlantId);
  if (selectedLineId) palletQuery = palletQuery.eq('production_line_id', selectedLineId);
  const { data: allPallets, error } = await palletQuery;
  if (error) return NextResponse.json({ success: false, errors: ['Unable to load pallets'] }, { status: 500 });
  const pallets = role === 'company_admin' ? allPallets || [] : (allPallets || []).filter((pallet: any) => allowedPalletCodes?.has(String(pallet.sscc)));
  const ids = (pallets || []).map((pallet: any) => pallet.id);
  const { data: assigned, error: assignedError } = ids.length
    ? await admin.from('shipment_pallets').select('pallet_id').eq('company_id', context.companyId).in('pallet_id', ids).is('released_at', null)
    : { data: [], error: null };
  if (assignedError) return NextResponse.json({ success: false, errors: ['Unable to check pallet assignments'] }, { status: 500 });
  const assignedIds = new Set((assigned || []).map((item: any) => item.pallet_id));
  const available = (pallets || []).filter((pallet: any) => !assignedIds.has(pallet.id));
  const availableIds = available.map((pallet: any) => pallet.id);
  const { data: cartons, error: cartonsError } = availableIds.length
    ? await admin.from('cartons').select('id,pallet_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('pallet_id', availableIds)
    : { data: [], error: null };
  if (cartonsError) return NextResponse.json({ success: false, errors: ['Unable to check pallet hierarchy'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxesError } = cartonIds.length
    ? await admin.from('boxes').select('id,carton_id,sku_id,unit_sku_master_id').eq('company_id', context.companyId).in('carton_id', cartonIds)
    : { data: [], error: null };
  if (boxesError) return NextResponse.json({ success: false, errors: ['Unable to check carton hierarchy'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitsError } = boxIds.length
    ? await admin.from('labels_units').select('id,box_id,sku_id,unit_sku_master_id,gtin,batch,mfd,expiry').eq('company_id', context.companyId).in('box_id', boxIds)
    : { data: [], error: null };
  if (unitsError) return NextResponse.json({ success: false, errors: ['Unable to check unit hierarchy'] }, { status: 500 });
  const items = available.map((pallet: any) => {
    const palletCartons = (cartons || []).filter((item: any) => item.pallet_id === pallet.id);
    const palletCartonIds = new Set(palletCartons.map((item: any) => item.id));
    const palletBoxes = (boxes || []).filter((item: any) => palletCartonIds.has(item.carton_id));
    const palletBoxIds = new Set(palletBoxes.map((item: any) => item.id));
    const palletUnits = (units || []).filter((item: any) => palletBoxIds.has(item.box_id));
    const productRows = [pallet, ...palletCartons, ...palletBoxes, ...palletUnits];
    const hierarchyIssues = validateShipmentHierarchy({ palletIds: [String(pallet.id)], cartons: palletCartons, boxes: palletBoxes, units: palletUnits });
    const productKeys = new Set(productRows.map(shipmentProductIdentityKey));
    const lotKeys = new Set(palletUnits.map(shipmentLotIdentityKey));
    const incompatible = invalidPalletProductIds(new Map([[String(pallet.id), productKeys]]), new Map([[String(pallet.id), lotKeys]])).length > 0;
    const reasons = hierarchyIssues.map((issue) => issue.message);
    if (incompatible && productKeys.has('unlinked')) reasons.push('Contains unlinked SKU or product records.');
    else if (incompatible) reasons.push('Contains mixed SKU, GTIN, batch, or expiry data.');
    const product = palletUnits[0] || productRows.find((item: any) => item.unit_sku_master_id || item.sku_id) || {};
    return { ...pallet, counts: { cartons: palletCartons.length, boxes: palletBoxes.length, units: palletUnits.length }, complete: reasons.length === 0, reasons, product: { sku_id: product.sku_id || null, unit_sku_master_id: product.unit_sku_master_id || null, gtin: product.gtin || null, batch: product.batch || null, expiry: product.expiry || null } };
  });
  return NextResponse.json({ success: true, data: { items }, errors: [] });
}
