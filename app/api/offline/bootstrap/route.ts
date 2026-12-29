import { NextResponse } from 'next/server';
import { canUseLine, canUsePlant, getAccessibleTraceCodes, getCurrentUserRole, hasPermission, phase1ScanContext } from '@/lib/phase1/auth';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'sku.view')) return NextResponse.json({ error: 'Your role cannot prepare an offline work cache.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const [plantsResult, skuResult, masterResult, unitsResult, boxesResult, cartonsResult, palletsResult, hierarchyResult, shipmentsResult] = await Promise.all([
    admin.from('plants').select('id,name,status').eq('company_id', context.companyId).eq('status', 'active').limit(500),
    admin.from('skus').select('id,sku_code,sku_name', { count: 'exact' }).eq('company_id', context.companyId).is('deleted_at', null).limit(5000),
    admin.from('unit_sku_master').select('id,sku_code,gtin,batch,expiry,mfd', { count: 'exact' }).eq('company_id', context.companyId).is('deleted_at', null).order('created_at', { ascending: false }).limit(5000),
    admin.from('labels_units').select('serial,batch,gtin,sku_id,generation_batch_id', { count: 'exact' }).eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(10000),
    admin.from('boxes').select('sscc,sku_id,generation_batch_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('cartons').select('sscc,sku_id,generation_batch_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('pallets').select('sscc,sku_id,generation_batch_id', { count: 'exact' }).eq('company_id', context.companyId).not('sscc', 'is', null).limit(5000),
    admin.from('packaging_hierarchy').select('parent_level,parent_code,child_level,child_code', { count: 'exact' }).eq('company_id', context.companyId).limit(20000),
    admin.from('shipments').select('id,shipment_number,status,plant_id,production_line_id,destination_name', { count: 'exact' }).eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500),
  ]);
  const failed = [plantsResult, skuResult, masterResult, unitsResult, boxesResult, cartonsResult, palletsResult, hierarchyResult, shipmentsResult].some((item) => item.error);
  if (failed) return NextResponse.json({ error: 'Could not prepare offline company cache' }, { status: 500 });
  const plantAccess = await Promise.all((plantsResult.data || []).map((plant) => canUsePlant(context, plant.id)));
  const allowedPlants = (plantsResult.data || []).filter((_plant, index) => plantAccess[index]);
  const allowedLines = new Set<string>();
  for (const plant of allowedPlants) {
    const { data: lines } = await admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('plant_id', plant.id).eq('is_active', true);
    for (const line of lines || []) if (await canUseLine(context, plant.id, line.id)) allowedLines.add(line.id);
  }
  const { data: scopedBatches } = await admin.from('code_generation_batches').select('id,plant_id,production_line_id').eq('company_id', context.companyId).not('plant_id', 'is', null).not('production_line_id', 'is', null);
  const allowedBatchIds = new Set<string>();
  for (const batch of scopedBatches || []) if (getCurrentUserRole(context) === 'company_admin' || (batch.plant_id && batch.production_line_id && await canUseLine(context, batch.plant_id, batch.production_line_id))) allowedBatchIds.add(batch.id);
  const companyAdmin = getCurrentUserRole(context) === 'company_admin';
  const traceCodes = companyAdmin ? null : await getAccessibleTraceCodes(context);
  const units = (unitsResult.data || []).filter((row: any) => companyAdmin || (row.generation_batch_id && allowedBatchIds.has(row.generation_batch_id)));
  const boxes = (boxesResult.data || []).filter((row: any) => companyAdmin || (row.generation_batch_id && allowedBatchIds.has(row.generation_batch_id)));
  const cartons = (cartonsResult.data || []).filter((row: any) => companyAdmin || (row.generation_batch_id && allowedBatchIds.has(row.generation_batch_id)));
  const pallets = (palletsResult.data || []).filter((row: any) => companyAdmin || (row.generation_batch_id && allowedBatchIds.has(row.generation_batch_id)));
  const hierarchy = (hierarchyResult.data || []).filter((row: any) => companyAdmin || (traceCodes?.has(String(row.parent_code)) && traceCodes.has(String(row.child_code))));
  const shipments = [];
  for (const shipment of shipmentsResult.data || []) if (await canUsePlant(context, shipment.plant_id) && (!shipment.production_line_id || await canUseLine(context, shipment.plant_id, shipment.production_line_id))) shipments.push(shipment);
  return NextResponse.json({
    success: true,
    snapshot: {
      company_id: context.companyId,
      user_id: context.userId,
      plants: allowedPlants,
      skus: skuResult.data || [],
      unit_sku_master: masterResult.data || [],
      units,
      boxes,
      cartons,
      pallets,
      hierarchy,
      shipments,
      production_lines: [...allowedLines],
      cached_at: new Date().toISOString(),
      truncated: (skuResult.count || 0) > (skuResult.data?.length || 0) || (masterResult.count || 0) > (masterResult.data?.length || 0) || (unitsResult.count || 0) > (unitsResult.data?.length || 0) || (boxesResult.count || 0) > (boxesResult.data?.length || 0) || (cartonsResult.count || 0) > (cartonsResult.data?.length || 0) || (palletsResult.count || 0) > (palletsResult.data?.length || 0) || (hierarchyResult.count || 0) > (hierarchyResult.data?.length || 0) || (shipmentsResult.count || 0) > (shipmentsResult.data?.length || 0),
    },
  });
}
