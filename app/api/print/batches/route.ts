import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';
import { filterAcceptedUnitLabels } from '@/lib/printCenter/selection';
import { buildPrintBatchRows } from '@/lib/printCenter/batchRows';

const LEVEL_TABLE = { unit: 'labels_units', box: 'boxes', carton: 'cartons', pallet: 'pallets' } as const;

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) return NextResponse.json({ error: 'Your role can view information but cannot print labels.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const url = new URL(req.url);
  const offset = Math.max(0, Math.min(100000, Number(url.searchParams.get('offset')) || 0));
  const generationBatchId = url.searchParams.get('generation_batch_id');
  const plantId = url.searchParams.get('plant_id');
  const lineId = url.searchParams.get('production_line_id');
  if (plantId && !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'You do not have access to this plant.' }, { status: 403 });
  if (lineId && (!plantId || !await canUseLine(context, plantId, lineId))) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  const limit = 50;
  let query = admin.from('code_generation_batches')
    .select('id,generation_family,source,batch_kind,import_session_id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot,generated_qty,created_at,status,plant_id,production_line_id')
    .eq('company_id', context.companyId).in('status', ['SUCCESS','PARTIAL_FAILED'])
    .order('created_at', { ascending: false }).range(offset, offset + limit);
  if (generationBatchId) query = query.eq('id', generationBatchId);
  if (plantId) query = query.eq('plant_id', plantId);
  if (lineId) query = query.eq('production_line_id', lineId);
  const { data: batches, error } = await query;
  if (error) return NextResponse.json({ error: 'Unable to load generated batches' }, { status: 500 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const page = [];
  for (const batch of batches || []) {
    if (role === 'company_admin' || (batch.plant_id && batch.production_line_id && await canUseLine(context, batch.plant_id, batch.production_line_id))) page.push(batch);
  }
  const visiblePage = page.slice(0, limit);
  if (!visiblePage.length) return NextResponse.json({ items: [], has_more: false, next_offset: offset, scope: `${context.companyId}:${context.userId}` });

  const [skuResult, masterResult, manifestResult] = await Promise.all([
    admin.from('skus').select('sku_code,sku_name').eq('company_id', context.companyId).is('deleted_at', null),
    admin.from('unit_sku_master').select('sku_code,batch,gtin,expiry').eq('company_id', context.companyId).is('deleted_at', null),
    admin.from('print_manifests').select('id,generation_batch_id,generation_batch_ids,packaging_level,status,created_at').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500),
  ]);
  if (skuResult.error || masterResult.error || manifestResult.error) return NextResponse.json({ error: 'Unable to load generated batch details' }, { status: 500 });
  const skuNames = new Map((skuResult.data || []).map((row: any) => [String(row.sku_code).toUpperCase(), row.sku_name]));
  const masterByKey = new Map((masterResult.data || []).map((row: any) => [`${String(row.sku_code).toUpperCase()}|${String(row.batch).toUpperCase()}`, row]));
  const manifestByBatch = new Map<string, any>();
  for (const manifest of manifestResult.data || []) {
    for (const id of [manifest.generation_batch_id, ...(manifest.generation_batch_ids || [])]) {
      const key=`${id}:${manifest.packaging_level || 'unit'}`;
      if (id && !manifestByBatch.has(key)) manifestByBatch.set(key, manifest);
    }
  }

  const counts = new Map<string, number>();
  for (const [level, table] of Object.entries(LEVEL_TABLE)) {
    const familyIds = visiblePage.filter((row: any) => level === 'unit' ? row.generation_family === 'UNIT' : row.generation_family === 'SSCC').map((row: any) => row.id);
    if (!familyIds.length) continue;
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error: rowsError } = await admin.from(table).select(level === 'unit' ? 'id,generation_batch_id' : 'generation_batch_id')
        .eq('company_id', context.companyId).in('generation_batch_id', familyIds).range(from, from + 999);
      if (rowsError) return NextResponse.json({ error: `Unable to count ${level} labels` }, { status: 500 });
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    let accepted = rows;
    if (level === 'unit' && rows.length) {
      const dispositions: any[] = [];
      for (let from = 0; from < rows.length; from += 500) {
        const { data, error: dispositionError } = await admin.from('label_dispositions').select('label_unit_id,disposition,created_at')
          .eq('company_id', context.companyId).in('label_unit_id', rows.slice(from, from + 500).map((row) => row.id)).order('created_at', { ascending: false });
        if (dispositionError) return NextResponse.json({ error: 'Unable to verify accepted labels' }, { status: 500 });
        dispositions.push(...(data || []));
      }
      accepted = filterAcceptedUnitLabels(rows, dispositions);
    }
    for (const row of accepted) {
      const key = `${row.generation_batch_id}:${level}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }

  const items = buildPrintBatchRows(visiblePage, counts, skuNames, masterByKey, manifestByBatch);
  return NextResponse.json({ items, has_more: !generationBatchId && (batches || []).length > limit, next_offset: offset + visiblePage.length, scope: `${context.companyId}:${context.userId}` });
}
