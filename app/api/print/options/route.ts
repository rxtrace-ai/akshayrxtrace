import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';
import { filterAcceptedUnitLabels } from '@/lib/printCenter/selection';

const LEVELS = ['unit', 'box', 'carton', 'pallet'] as const;
type Level = typeof LEVELS[number];

async function allRows(makeQuery: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await makeQuery(from, from + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) return { data: rows, error: null };
  }
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) return NextResponse.json({ error: 'Your role can view information but cannot print labels.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const url = new URL(req.url);
  const skuCode = url.searchParams.get('sku_code')?.trim().toUpperCase();
  const requestedGenerationBatchId = url.searchParams.get('generation_batch_id')?.trim() || null;
  const plantId = url.searchParams.get('plant_id');
  const lineId = url.searchParams.get('production_line_id');
  if (plantId && !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'You do not have access to this plant.' }, { status: 403 });
  if (lineId && (!plantId || !await canUseLine(context, plantId, lineId))) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });

  if (!skuCode) {
    const [skusResult, mastersResult] = await Promise.all([
      admin.from('skus').select('id,sku_code,sku_name').eq('company_id', context.companyId).is('deleted_at', null).order('sku_code'),
      admin.from('unit_sku_master').select('sku_code,gtin,batch,expiry').eq('company_id', context.companyId).is('deleted_at', null),
    ]);
    if (skusResult.error || mastersResult.error) return NextResponse.json({ error: 'Unable to load company print products' }, { status: 500 });
    const skuByCode = new Map((skusResult.data || []).map((sku: any) => [String(sku.sku_code).toUpperCase(), sku]));
    for (const master of mastersResult.data || []) {
      const code = String(master.sku_code).toUpperCase();
      if (!skuByCode.has(code)) skuByCode.set(code, { id: null, sku_code: master.sku_code, sku_name: master.sku_code });
    }
    return NextResponse.json({ items: [...skuByCode.values()] });
  }

  const { data: sku, error: skuError } = await admin.from('skus').select('id,sku_code,sku_name').eq('company_id', context.companyId).ilike('sku_code', skuCode).is('deleted_at', null).maybeSingle();
  if (skuError) return NextResponse.json({ error: 'Unable to verify selected SKU' }, { status: 500 });
  const { data: masters, error: masterError } = await admin.from('unit_sku_master').select('sku_code,gtin,batch,expiry').eq('company_id', context.companyId).ilike('sku_code', skuCode).is('deleted_at', null);
  if (masterError) return NextResponse.json({ error: 'Unable to load SKU batches' }, { status: 500 });
  const normalizedCode = String(sku?.sku_code || masters?.[0]?.sku_code || '').toUpperCase();
  if (!normalizedCode) return NextResponse.json({ items: [] });

  const { data: generations, error: generationError } = await allRows((from, to) => {
    let query = admin.from('code_generation_batches')
      .select('id,generation_family,sku_code_snapshot,product_batch_snapshot,unit_sku_master_id,symbol_type,created_at,plant_id,production_line_id')
      .eq('company_id', context.companyId).ilike('sku_code_snapshot', normalizedCode).order('created_at', { ascending: false }).range(from, to);
    if (plantId) query = query.eq('plant_id', plantId);
    if (lineId) query = query.eq('production_line_id', lineId);
    return query;
  });
  if (generationError) return NextResponse.json({ error: 'Unable to load accepted print batches' }, { status: 500 });
  const accessibleGenerations = [];
  for (const generation of generations || []) if (role === 'company_admin' || (generation.plant_id && generation.production_line_id && await canUseLine(context, generation.plant_id, generation.production_line_id))) accessibleGenerations.push(generation);
  const selectedGenerations = requestedGenerationBatchId ? accessibleGenerations.filter((row: any) => row.id === requestedGenerationBatchId) : accessibleGenerations;
  if (requestedGenerationBatchId && !selectedGenerations.length) return NextResponse.json({ error: 'Generated batch was not found for this company and SKU' }, { status: 404 });
  const generationIds = selectedGenerations.map((row: any) => row.id);
  const byLevel = Object.fromEntries(LEVELS.map((level) => [level, new Map<string, number>()])) as Record<Level, Map<string, number>>;
  for (const level of LEVELS) {
    const ids = selectedGenerations.filter((row: any) => level === 'unit' ? row.generation_family === 'UNIT' : row.generation_family === 'SSCC').map((row: any) => row.id);
    if (!ids.length) continue;
    const table = level === 'unit' ? 'labels_units' : level === 'box' ? 'boxes' : `${level}s`;
    for (let start = 0; start < ids.length; start += 500) {
      const chunk = ids.slice(start, start + 500);
      const result = await allRows((from, to) => admin.from(table).select(level === 'unit' ? 'id,generation_batch_id' : 'generation_batch_id').eq('company_id', context.companyId).in('generation_batch_id', chunk).range(from, to));
      if (result.error) return NextResponse.json({ error: `Unable to count ${level} labels` }, { status: 500 });
      let countRows = result.data || [];
      if (level === 'unit' && countRows.length) {
        const unitIds = countRows.map((row:any)=>row.id);
        const dispositions:any[]=[];
        for(let from=0;from<unitIds.length;from+=500){const ids=unitIds.slice(from,from+500);const {data,error}=await admin.from('label_dispositions').select('label_unit_id,disposition,created_at').eq('company_id',context.companyId).in('label_unit_id',ids).order('created_at',{ascending:false});if(error)return NextResponse.json({error:'Unable to verify accepted unit labels'},{status:500});dispositions.push(...(data||[]));}
        countRows = filterAcceptedUnitLabels(countRows,dispositions);
      }
      for (const row of countRows) {
        const id = String((row as any).generation_batch_id);
        byLevel[level].set(id, (byLevel[level].get(id) || 0) + 1);
      }
    }
  }

  const batchMap = new Map<string, any>();
  for (const master of masters || []) {
    const batch = String(master.batch || '').trim();
    if (!batch) continue;
    const matching = selectedGenerations.filter((row: any) => String(row.sku_code_snapshot).toUpperCase() === normalizedCode && String(row.product_batch_snapshot || '').toUpperCase() === batch.toUpperCase());
    if (!matching.length) continue;
    const key = `${batch.toUpperCase()}|${String(master.gtin || '')}|${String(master.expiry || '')}`;
    const existing = batchMap.get(key) || { sku_code: normalizedCode, batch, gtin: master.gtin, expiry: master.expiry, generation_batch_ids: [], available_by_level: Object.fromEntries(LEVELS.map((level) => [level, 0])) };
    for (const generation of matching) {
      if (existing.generation_batch_ids.includes(generation.id)) continue;
      existing.generation_batch_ids.push(generation.id);
      for (const level of LEVELS) existing.available_by_level[level] += byLevel[level].get(generation.id) || 0;
    }
    batchMap.set(key, existing);
  }
  // Batch selector entries only contain user-facing product data and quantity summaries.
  return NextResponse.json({ sku: { id: sku?.id || null, sku_code: normalizedCode, sku_name: sku?.sku_name || normalizedCode }, items: [...batchMap.values()].map(({ generation_batch_ids: _ids, ...item }) => item), generation_batch_count: generationIds.length });
}
