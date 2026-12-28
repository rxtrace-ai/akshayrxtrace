import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, hasPermission, canUseLine } from '@/lib/phase1/auth';

export const dynamic = 'force-dynamic';
const levels = { unit: { parent: 'boxes', child: 'labels_units', childCode: 'serial', fk: 'box_id' }, box: { parent: 'cartons', child: 'boxes', childCode: 'sscc', fk: 'carton_id' }, carton: { parent: 'pallets', child: 'cartons', childCode: 'sscc', fk: 'pallet_id' } } as const;

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req); if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot view aggregation work.' }, { status: 403 });
  const url = new URL(req.url), level = url.searchParams.get('level') as keyof typeof levels, parentCode = url.searchParams.get('parent') || '';
  const plantId = url.searchParams.get('plant_id'), lineId = url.searchParams.get('production_line_id');
  if (!(level in levels) || !parentCode) return NextResponse.json({ error: 'Select a parent and aggregation level.' }, { status: 400 });
  if (!await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'Select a plant and permitted production line.' }, { status: 403 });
  const c = levels[level], admin = getSupabaseAdmin();
  const [parentResult, childResult] = await Promise.all([
    admin.from(c.parent).select('*').eq('company_id', context.companyId).eq('sscc', parentCode).maybeSingle(),
    admin.from(c.child).select('*').eq('company_id', context.companyId).is(c.fk, null).order(c.childCode).limit(10000),
  ]);
  if (parentResult.error || childResult.error) return NextResponse.json({ error: 'Unable to load compatible children.' }, { status: 500 });
  if (!parentResult.data) return NextResponse.json({ error: 'Parent SSCC not found for this company.' }, { status: 404 });
  const parent: any = parentResult.data;
  let children: any[] = childResult.data || [];
  if (parent.unit_sku_master_id) children = children.filter((item) => item.unit_sku_master_id === parent.unit_sku_master_id);
  if (parent.sku_id) children = children.filter((item) => !item.sku_id || item.sku_id === parent.sku_id);
  if (level === 'unit') {
    const sku = url.searchParams.get('sku'), batch = url.searchParams.get('batch');
    if (sku) children = children.filter((item) => item.sku_id === sku || item.unit_sku_master_id === sku);
    if (batch) children = children.filter((item) => String(item.batch || '') === batch);
  }
  const masterIds = [...new Set(children.map((item) => item.unit_sku_master_id).filter(Boolean))];
  const skuIds = [...new Set(children.map((item) => item.sku_id).filter(Boolean))];
  const [masters, skus] = await Promise.all([
    masterIds.length ? admin.from('unit_sku_master').select('id,sku_code,gtin,batch,expiry').eq('company_id', context.companyId).in('id', masterIds) : Promise.resolve({ data: [], error: null }),
    skuIds.length ? admin.from('skus').select('id,sku_code').eq('company_id', context.companyId).in('id', skuIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (masters.error || skus.error) return NextResponse.json({ error: 'Unable to load product details for available children.' }, { status: 500 });
  const masterMap = new Map((masters.data || []).map((item: any) => [item.id, item]));
  const skuMap = new Map((skus.data || []).map((item: any) => [item.id, item]));
  return NextResponse.json({ parent: { sscc: parentCode, id: parent.id }, children: children.map((item) => { const master: any = masterMap.get(item.unit_sku_master_id); const sku: any = skuMap.get(item.sku_id); return { id: item.id, code: item[c.childCode], sku_id: item.sku_id || null, unit_sku_master_id: item.unit_sku_master_id || null, sku_code: master?.sku_code || sku?.sku_code || 'Unlinked SKU', gtin: item.gtin || master?.gtin || null, batch: item.batch || master?.batch || null, expiry: item.expiry || master?.expiry || null }; }) });
}
