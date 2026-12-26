import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';
import { createTrustTagsAggregationPayload, mockTrustTagsResponse } from '@/lib/integrations/trusttags/payload';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('regulatory_transactions')
    .select('id,provider_key,request_id,submission_type,status,request_payload,response_payload,warning_messages,error_messages,attempt_count,submitted_at,last_attempt_at')
    .eq('company_id', context.companyId).order('submitted_at', { ascending: false }).limit(200);
  if (error) return NextResponse.json({ error: 'Unable to load submissions' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(true);
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const requestId = String(body?.request_id || '').trim();
  if (!requestId || requestId.length > 120 || body?.submission_type !== 'aggregation') return NextResponse.json({ error: 'A request_id and aggregation submission_type are required' }, { status: 400 });
  let payload;
  try { payload = createTrustTagsAggregationPayload({ ...body.payload, request_id: requestId, company_id: context.companyId }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid payload' }, { status: 400 }); }
  const requestHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const admin = getSupabaseAdmin();
  const { data: existing } = await admin.from('regulatory_transactions').select('*').eq('company_id', context.companyId).eq('provider_key', 'trusttags').eq('request_id', requestId).maybeSingle();
  if (existing) {
    if (existing.request_hash !== requestHash) return NextResponse.json({ error: 'request_id was already used with a different payload' }, { status: 409 });
    return NextResponse.json({ item: existing, duplicate: true, live_submission: false });
  }
  const mock = mockTrustTagsResponse(payload);
  const row = {
    company_id: context.companyId, provider_key: 'trusttags', request_id: requestId, request_hash: requestHash,
    submission_type: 'aggregation', request_payload: payload, response_payload: mock,
    status: 'not_connected', warning_messages: mock.warnings, error_messages: [], attempt_count: 0,
    submitted_by: context.userId,
  };
  const { data, error } = await admin.from('regulatory_transactions').insert(row).select('*').maybeSingle();
  if (error) {
    if (error.code === '23505') {
      const { data: replay } = await admin.from('regulatory_transactions').select('*').eq('company_id', context.companyId).eq('provider_key', 'trusttags').eq('request_id', requestId).maybeSingle();
      if (replay) {
        if (replay.request_hash !== requestHash) return NextResponse.json({ error: 'request_id was already used with a different payload' }, { status: 409 });
        return NextResponse.json({ item: replay, duplicate: true, live_submission: false });
      }
    }
    return NextResponse.json({ error: 'Unable to record submission' }, { status: 500 });
  }
  return NextResponse.json({ item: data, duplicate: false, live_submission: false }, { status: 202 });
}
