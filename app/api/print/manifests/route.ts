import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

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
  if (!['pdf','png','zpl','epl','csv','txt'].includes(format) || !Number.isInteger(itemCount) || itemCount < 1 || itemCount > 100000 || !requestId || requestId.length > 120 || (checksum && !/^[a-f0-9]{64}$/i.test(checksum))) {
    return NextResponse.json({ error: 'A supported format and valid item_count are required' }, { status: 400 });
  }
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const batchId = body?.generation_batch_id ? String(body.generation_batch_id) : null;
  if (batchId) {
    const { data: batch, error: batchError } = await admin.from('code_generation_batches').select('id').eq('company_id', context.companyId).eq('id', batchId).maybeSingle();
    if (batchError) return NextResponse.json({ error: 'Unable to verify generation batch ownership' }, { status: 500 });
    if (!batch) return NextResponse.json({ error: 'Generation batch not found in this company' }, { status: 404 });
  }
  const { data: existing, error: existingError } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (existingError) return NextResponse.json({ error: 'Unable to check print request history' }, { status: 500 });
  if (existing) {
    if (existing.format !== format || existing.item_count !== itemCount || existing.generation_batch_id !== batchId || existing.template_key !== templateKey || existing.checksum_sha256 !== checksum) return NextResponse.json({ error: 'Request ID was reused with different print details' }, { status: 409 });
    return NextResponse.json({ item: existing, duplicate: true });
  }
  const { data, error } = await admin.from('print_manifests').insert({
    company_id: context.companyId, plant_id: plantId, generation_batch_id: batchId,
    request_id: requestId, template_key: templateKey, format, item_count: itemCount, checksum_sha256: checksum,
    status: body?.status === 'reprinted' ? 'reprinted' : 'generated', exported_at: new Date().toISOString(),
    printer_name: body?.printer_name ? String(body.printer_name).slice(0, 120) : null,
    requested_by: context.userId,
  }).select('*').single();
  if (error) {
    if (error.code === '23505') {
      const { data: replay } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
      if (replay && replay.format === format && replay.item_count === itemCount && replay.checksum_sha256 === checksum) return NextResponse.json({ item: replay, duplicate: true });
      return NextResponse.json({ error: 'Request ID was concurrently used for another print operation' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Unable to create print manifest' }, { status: 500 });
  }
  return NextResponse.json({ item: data }, { status: 201 });
}
