import { NextResponse } from 'next/server';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const admin = getSupabaseAdmin();
  const [plantsResult, skuResult, masterResult, unitsResult, boxesResult, cartonsResult, palletsResult, hierarchyResult, shipmentsResult] = await Promise.all([
    admin.from('plants').select('id,name,status').eq('company_id', context.companyId).eq('status', 'active').limit(500),
    admin.from('skus').select('id,sku_code,sku_name', { count: 'exact' }).eq('company_id', context.companyId).is('deleted_at', null).limit(5000),
    admin.from('unit_sku_master').select('id,sku_code,gtin,batch,expiry,mfd', { count: 'exact' }).eq('company_id', context.companyId).is('deleted_at', null).order('created_at', { ascending: false }).limit(5000),
    admin.from('labels_units').select('serial,batch,gtin,sku_id', { count: 'exact' }).eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(10000),
    admin.from('boxes').select('sscc,sku_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('cartons').select('sscc,sku_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('pallets').select('sscc,sku_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('packaging_hierarchy').select('parent_level,parent_code,child_level,child_code', { count: 'exact' }).eq('company_id', context.companyId).limit(20000),
    admin.from('shipments').select('id,shipment_number,status,plant_id,destination_name', { count: 'exact' }).eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500),
  ]);
  const failed = [plantsResult, skuResult, masterResult, unitsResult, boxesResult, cartonsResult, palletsResult, hierarchyResult, shipmentsResult].some((item) => item.error);
  if (failed) return NextResponse.json({ error: 'Could not prepare offline company cache' }, { status: 500 });
  const plantAccess = await Promise.all((plantsResult.data || []).map((plant) => canUsePlant(context, plant.id)));
  const allowedPlants = (plantsResult.data || []).filter((_plant, index) => plantAccess[index]);
  return NextResponse.json({
    success: true,
    snapshot: {
      company_id: context.companyId,
      user_id: context.userId,
      plants: allowedPlants,
      skus: skuResult.data || [],
      unit_sku_master: masterResult.data || [],
      units: unitsResult.data || [],
      boxes: boxesResult.data || [],
      cartons: cartonsResult.data || [],
      pallets: palletsResult.data || [],
      hierarchy: hierarchyResult.data || [],
      shipments: shipmentsResult.data || [],
      cached_at: new Date().toISOString(),
      truncated: (skuResult.count || 0) > (skuResult.data?.length || 0) || (masterResult.count || 0) > (masterResult.data?.length || 0) || (unitsResult.count || 0) > (unitsResult.data?.length || 0) || (boxesResult.count || 0) > (boxesResult.data?.length || 0) || (cartonsResult.count || 0) > (cartonsResult.data?.length || 0) || (palletsResult.count || 0) > (palletsResult.data?.length || 0) || (hierarchyResult.count || 0) > (hierarchyResult.data?.length || 0) || (shipmentsResult.count || 0) > (shipmentsResult.data?.length || 0),
    },
  });
}
