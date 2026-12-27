import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';
import { createPrintManifestSelection } from '@/lib/printCenter/selection';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: 'Unable to load print manifests' }, { status: 500 });
  const ids = (data || []).map((item) => item.id);
  const { data: events, error: eventError } = ids.length ? await admin.from('print_manifest_events').select('*').eq('company_id', context.companyId).in('manifest_id', ids).order('event_time', { ascending: true }) : { data: [], error: null };
  if (eventError) return NextResponse.json({ error: 'Unable to load print audit history' }, { status: 500 });
  const byManifest = new Map<string, any[]>();
  for (const event of events || []) byManifest.set(event.manifest_id, [...(byManifest.get(event.manifest_id) || []), event]);
  return NextResponse.json({ items: (data || []).map((item) => ({ ...item, events: byManifest.get(item.id) || [] })) });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const format = String(body?.format || '').toLowerCase();
  const itemCount = Number(body?.item_count);
  const requestId = String(body?.request_id || '').trim();
  const plantId = body?.plant_id ? String(body.plant_id) : null;
  const templateKey = String(body?.template_key || 'standard-unit').trim().slice(0, 80);
  const checksum = body?.checksum_sha256 == null ? null : String(body.checksum_sha256);
  const skuCode = body?.sku_code ? String(body.sku_code).trim().toUpperCase() : null;
  const productBatch = body?.product_batch ? String(body.product_batch).trim() : null;
  const packagingLevel = body?.packaging_level ? String(body.packaging_level).trim().toLowerCase() : null;
  const generationBatchIds: string[] = Array.isArray(body?.generation_batch_ids) ? [...new Set<string>((body.generation_batch_ids as unknown[]).map((value) => String(value)))] : [];
  if (!['pdf','png','jpg','zpl','epl','csv','txt'].includes(format) || !Number.isInteger(itemCount) || itemCount < 1 || itemCount > 100000 || !requestId || requestId.length > 120 || (checksum && !/^[a-f0-9]{64}$/i.test(checksum))) {
    return NextResponse.json({ error: 'A supported format and valid item_count are required' }, { status: 400 });
  }
  if ((skuCode || productBatch || packagingLevel || generationBatchIds.length) && (!skuCode || !productBatch || !['unit','box','carton','pallet'].includes(packagingLevel || '') || !generationBatchIds.length)) return NextResponse.json({ error: 'SKU, batch, packaging level and resolved generation batches are required together' }, { status: 400 });
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const batchId = body?.generation_batch_id ? String(body.generation_batch_id) : null;
  const resolvedBatchIds: string[] = generationBatchIds.length ? generationBatchIds : batchId ? [batchId] : [];
  if (resolvedBatchIds.length) {
    let batchQuery = admin.from('code_generation_batches').select('id,sku_code_snapshot,product_batch_snapshot,generation_family').eq('company_id', context.companyId).in('id', resolvedBatchIds);
    if (skuCode) batchQuery = batchQuery.ilike('sku_code_snapshot', skuCode).ilike('product_batch_snapshot', productBatch!);
    const { data: batches, error: batchError } = await batchQuery;
    if (batchError) return NextResponse.json({ error: 'Unable to verify generation batch ownership' }, { status: 500 });
    if ((batches || []).length !== resolvedBatchIds.length) return NextResponse.json({ error: 'Generation batch does not match the selected company, SKU and batch' }, { status: 404 });
    if (packagingLevel && (batches || []).some((batch: any) => (packagingLevel === 'unit' ? batch.generation_family !== 'UNIT' : batch.generation_family !== 'SSCC'))) return NextResponse.json({ error: 'Generation batch packaging level does not match the selection' }, { status: 400 });
  }
  const printerProfileId = body?.printer_profile_id ? String(body.printer_profile_id) : null;
  if (printerProfileId) {
    const { data: printer, error: printerError } = await admin.from('print_printer_profiles').select('id,production_line').eq('company_id', context.companyId).eq('id', printerProfileId).eq('is_active', true).maybeSingle();
    if (printerError) return NextResponse.json({ error: 'Unable to verify printer profile' }, { status: 500 });
    if (!printer) return NextResponse.json({ error: 'Printer profile is unavailable in this company' }, { status: 404 });
  }
  const manifestBatchId = resolvedBatchIds.length === 1 ? resolvedBatchIds[0] : null;
  const selectionMetadata = skuCode && productBatch && packagingLevel
    ? createPrintManifestSelection({ skuCode, batch: productBatch, level: packagingLevel as 'unit' | 'box' | 'carton' | 'pallet', quantity: itemCount, generationBatchIds: resolvedBatchIds })
    : null;
  const { data: existing, error: existingError } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (existingError) return NextResponse.json({ error: 'Unable to check print request history' }, { status: 500 });
  if (existing) {
    if (existing.format !== format || existing.item_count !== itemCount || existing.generation_batch_id !== manifestBatchId || existing.template_key !== templateKey || existing.checksum_sha256 !== checksum || (existing.sku_code_snapshot || null) !== skuCode || (existing.product_batch_snapshot || null) !== productBatch || (existing.packaging_level || null) !== packagingLevel) return NextResponse.json({ error: 'Request ID was reused with different print details' }, { status: 409 });
    return NextResponse.json({ item: existing, duplicate: true });
  }
  const { data, error } = await admin.from('print_manifests').insert({
    company_id: context.companyId, plant_id: plantId, generation_batch_id: manifestBatchId,
    sku_code_snapshot: selectionMetadata?.sku_code_snapshot || null, product_batch_snapshot: selectionMetadata?.product_batch_snapshot || null, packaging_level: selectionMetadata?.packaging_level || null, generation_batch_ids: selectionMetadata?.generation_batch_ids.length ? selectionMetadata.generation_batch_ids : null,
    request_id: requestId, template_key: templateKey, format, item_count: itemCount, checksum_sha256: checksum,
    status: body?.status === 'reprinted' ? 'reprinted' : 'generated', exported_at: new Date().toISOString(),
    printer_name: body?.printer_name ? String(body.printer_name).slice(0, 120) : null,
    gtin_snapshot: body?.gtin ? String(body.gtin).slice(0, 32) : null,
    label_references: Array.isArray(body?.label_references) ? body.label_references.slice(0, 100000) : [],
    printer_profile_id: printerProfileId,
    production_line: body?.production_line ? String(body.production_line).slice(0, 120) : null,
    device_label: body?.device_label ? String(body.device_label).slice(0, 120) : null,
    requested_by: context.userId,
  }).select('*').single();
  if (error) {
    if (error.code === '23505') {
      const { data: replay } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
      if (replay && replay.format === format && replay.item_count === itemCount && replay.checksum_sha256 === checksum && (replay.sku_code_snapshot || null) === skuCode && (replay.product_batch_snapshot || null) === productBatch && (replay.packaging_level || null) === packagingLevel) return NextResponse.json({ item: replay, duplicate: true });
      return NextResponse.json({ error: 'Request ID was concurrently used for another print operation' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Unable to create print manifest' }, { status: 500 });
  }
  return NextResponse.json({ item: data }, { status: 201 });
}
