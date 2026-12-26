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
    ? await admin.from('cartons').select('id,pallet_id').eq('company_id', context.companyId).in('pallet_id', availableIds)
    : { data: [], error: null };
  if (cartonsError) return NextResponse.json({ success: false, errors: ['Unable to check pallet hierarchy'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxesError } = cartonIds.length
    ? await admin.from('boxes').select('id,carton_id').eq('company_id', context.companyId).in('carton_id', cartonIds)
    : { data: [], error: null };
  if (boxesError) return NextResponse.json({ success: false, errors: ['Unable to check carton hierarchy'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitsError } = boxIds.length
    ? await admin.from('labels_units').select('id,box_id').eq('company_id', context.companyId).in('box_id', boxIds)
    : { data: [], error: null };
  if (unitsError) return NextResponse.json({ success: false, errors: ['Unable to check unit hierarchy'] }, { status: 500 });
  const items = available.map((pallet: any) => {
    const palletCartons = (cartons || []).filter((item: any) => item.pallet_id === pallet.id);
    const palletCartonIds = new Set(palletCartons.map((item: any) => item.id));
    const palletBoxes = (boxes || []).filter((item: any) => palletCartonIds.has(item.carton_id));
    const palletBoxIds = new Set(palletBoxes.map((item: any) => item.id));
    const unitCount = (units || []).filter((item: any) => palletBoxIds.has(item.box_id)).length;
    return { ...pallet, counts: { cartons: palletCartons.length, boxes: palletBoxes.length, units: unitCount }, complete: palletCartons.length > 0 && palletBoxes.length > 0 && unitCount > 0 };
  });
  return NextResponse.json({ success: true, data: { items }, errors: [] });
}
