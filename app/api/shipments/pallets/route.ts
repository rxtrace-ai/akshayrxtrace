import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const admin = getSupabaseAdmin();
  const { data: pallets, error } = await admin.from('pallets').select('id,sscc,sku_id,created_at').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500);
  if (error) return NextResponse.json({ success: false, errors: ['Unable to load pallets'] }, { status: 500 });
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
    ? await admin.from('labels_units').select('id,box_id,sku_id,unit_sku_master_id,gtin,batch,expiry').eq('company_id', context.companyId).in('box_id', boxIds)
    : { data: [], error: null };
  if (unitsError) return NextResponse.json({ success: false, errors: ['Unable to check unit hierarchy'] }, { status: 500 });
  const items = available.map((pallet: any) => {
    const palletCartons = (cartons || []).filter((item: any) => item.pallet_id === pallet.id);
    const palletCartonIds = new Set(palletCartons.map((item: any) => item.id));
    const palletBoxes = (boxes || []).filter((item: any) => palletCartonIds.has(item.carton_id));
    const palletBoxIds = new Set(palletBoxes.map((item: any) => item.id));
    const unitCount = (units || []).filter((item: any) => palletBoxIds.has(item.box_id)).length;
    const palletUnits = (units || []).filter((item: any) => palletBoxIds.has(item.box_id));
    const productRows = [pallet, ...palletCartons, ...palletBoxes, ...palletUnits];
    const identities = new Set(productRows.map((item: any) => item.unit_sku_master_id ? `master:${item.unit_sku_master_id}` : item.sku_id ? `sku:${item.sku_id}` : 'unlinked'));
    const lots = new Set(palletUnits.map((item: any) => `${item.gtin || ''}|${item.batch || ''}|${item.expiry || ''}`));
    const reasons: string[] = [];
    if (!palletCartons.length) reasons.push('No cartons are linked to this pallet.');
    if (!palletBoxes.length) reasons.push('No boxes are linked under its cartons.');
    if (!unitCount) reasons.push('No units are linked under its boxes.');
    if (identities.has('unlinked')) reasons.push('Contains unlinked SKU or product records.');
    if (identities.size > 1 || lots.size > 1) reasons.push('Contains mixed SKU, GTIN, batch, or expiry data.');
    const product = palletUnits[0] || productRows.find((item: any) => item.unit_sku_master_id || item.sku_id) || {};
    return { ...pallet, counts: { cartons: palletCartons.length, boxes: palletBoxes.length, units: unitCount }, complete: reasons.length === 0, reasons, product: { sku_id: product.sku_id || null, unit_sku_master_id: product.unit_sku_master_id || null, gtin: product.gtin || null, batch: product.batch || null, expiry: product.expiry || null } };
  });
  return NextResponse.json({ success: true, data: { items }, errors: [] });
}
