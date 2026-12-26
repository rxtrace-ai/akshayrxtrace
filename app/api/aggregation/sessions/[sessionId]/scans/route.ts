import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function POST(req: Request, route: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  const { sessionId } = await route.params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const code = String(body?.code || '').trim();
  const idempotencyKey = String(body?.idempotency_key || '').trim();
  if (!code || code.length > 256 || !idempotencyKey || idempotencyKey.length > 160) return NextResponse.json({ error: 'code (max 256 chars) and idempotency_key are required' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: session, error: sessionError } = await admin.from('aggregation_sessions').select('*').eq('id', sessionId).eq('company_id', context.companyId).maybeSingle();
  if (sessionError || !session) return NextResponse.json({ error: 'Aggregation session not found' }, { status: 404 });
  if (session.status !== 'open') return NextResponse.json({ error: 'Aggregation session is closed' }, { status: 409 });
  if (!await canUsePlant(context, session.plant_id)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const { data: replay } = await admin.from('aggregation_scan_events').select('*').eq('company_id', context.companyId).eq('session_id', sessionId).eq('idempotency_key', idempotencyKey).maybeSingle();
  if (replay) return NextResponse.json({ item: replay, duplicate_request: true });
  const expectedLevel = session.parent_level === 'box' ? 'unit' : session.parent_level === 'carton' ? 'box' : 'carton';
  const table = expectedLevel === 'unit' ? 'labels_units' : expectedLevel === 'box' ? 'boxes' : 'cartons';
  const codeColumn = expectedLevel === 'unit' ? 'serial' : 'sscc';
  const { data: child, error: childError } = await admin.from(table).select(expectedLevel === 'unit' ? 'id,batch,sku_id' : 'id,sku_id').eq('company_id', context.companyId).eq(codeColumn, code).maybeSingle();
  const childData = child as any;
  let scanStatus = 'accepted';
  let detail: string | null = null;
  if (childError || !child) { scanStatus = 'invalid'; detail = 'Code not found for this company'; }
  else if (body?.packaging_level && body.packaging_level !== expectedLevel) { scanStatus = 'wrong_level'; detail = 'Scanned packaging level does not match the session'; }
  else if (expectedLevel === 'unit' && session.expected_batch && childData?.batch !== session.expected_batch) { scanStatus = 'wrong_batch'; detail = 'Scanned unit belongs to a different batch'; }
  else if (session.expected_sku_code) {
    const { data: sku, error: skuError } = childData?.sku_id
      ? await admin.from('skus').select('sku_code').eq('company_id', context.companyId).eq('id', childData.sku_id).maybeSingle()
      : { data: null, error: null };
    if (skuError || !sku || sku.sku_code !== session.expected_sku_code) { scanStatus = 'invalid'; detail = 'Scanned code belongs to a different or unlinked SKU'; }
  }
  if (scanStatus === 'accepted') {
    const { data: prior } = await admin.from('aggregation_scan_events').select('id').eq('company_id', context.companyId).eq('session_id', sessionId).eq('code', code).eq('scan_status', 'accepted').maybeSingle();
    if (prior) { scanStatus = 'duplicate'; detail = 'Code has already been scanned in this session'; }
  }
  const scannedLevel = ['unit', 'box', 'carton', 'pallet'].includes(String(body?.packaging_level)) ? String(body.packaging_level) : expectedLevel;
  const { data, error } = await admin.from('aggregation_scan_events').insert({
    company_id: context.companyId, session_id: sessionId, idempotency_key: idempotencyKey,
    code, packaging_level: scannedLevel, batch: body?.batch || childData?.batch || null,
    scan_status: scanStatus, detail, actor_id: context.handsetId ? null : context.userId, handset_id: context.handsetId || null,
  }).select('*').single();
  if (error?.code === '23505') {
    const { data: racedReplay } = await admin.from('aggregation_scan_events').select('*').eq('company_id', context.companyId).eq('session_id', sessionId).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (racedReplay) return NextResponse.json({ item: racedReplay, duplicate_request: true });
    if (scanStatus === 'accepted') {
      const duplicate = await admin.from('aggregation_scan_events').insert({
        company_id: context.companyId, session_id: sessionId, idempotency_key: `${idempotencyKey}:duplicate`.slice(0, 160),
        code, packaging_level: scannedLevel, batch: body?.batch || childData?.batch || null,
        scan_status: 'duplicate', detail: 'A concurrent request already recorded this code', actor_id: context.handsetId ? null : context.userId, handset_id: context.handsetId || null,
      }).select('*').single();
      if (!duplicate.error) return NextResponse.json({ item: duplicate.data }, { status: 422 });
    }
  }
  if (error) return NextResponse.json({ error: 'Unable to record scan' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: scanStatus === 'accepted' ? 201 : 422 });
}
