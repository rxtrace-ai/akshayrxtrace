import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canAccessTraceCode, canUseLine, canUsePlant, getCurrentUserRole, hasPermission, phase1ScanContext } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function POST(req: Request, route: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot correct aggregation scans.' }, { status: 403 });
  const { sessionId } = await route.params;
  const body = await req.json().catch(() => null);
  const code = String(body?.code || '').trim();
  const reason = String(body?.reason || '').trim().slice(0, 500);
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  if (!code || !reason || !requestId || requestId.length > 160) return NextResponse.json({ error: 'Code, correction reason, and request ID are required.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: session } = await admin.from('aggregation_sessions').select('id,status,parent_code,plant_id,production_line_id').eq('company_id', context.companyId).eq('id', sessionId).maybeSingle();
  if (!session) return NextResponse.json({ error: 'Aggregation session not found.' }, { status: 404 });
  if (!['open','paused'].includes(String(session.status))) return NextResponse.json({ error: 'Only an open or paused session can be corrected.' }, { status: 409 });
  if (!await canUsePlant(context, session.plant_id) || (session.production_line_id && !await canUseLine(context, session.plant_id, session.production_line_id))) return NextResponse.json({ error: 'Aggregation session scope denied.' }, { status: 403 });
  if ((getCurrentUserRole(context) === 'operator' || getCurrentUserRole(context) === 'line_supervisor') && !session.production_line_id) return NextResponse.json({ error: 'This session has no production-line assignment.' }, { status: 403 });
  const { data: prior } = await admin.from('aggregation_scan_events').select('*').eq('company_id', context.companyId).eq('session_id', sessionId).eq('correction_request_id', requestId).maybeSingle();
  if (prior) return prior.code === code && prior.correction_reason === reason
    ? NextResponse.json({ item: prior, duplicate_request: true, corrected: true })
    : NextResponse.json({ error: 'Correction request ID was reused with different details.' }, { status: 409 });
  if (!await canAccessTraceCode(context, session.parent_code) || !await canAccessTraceCode(context, code)) return NextResponse.json({ error: 'You do not have access to the aggregation code.' }, { status: 403 });
  const { data: accepted } = await admin.from('aggregation_scan_events').select('id,code,scan_status').eq('company_id', context.companyId).eq('session_id', sessionId).eq('code', code).eq('scan_status', 'accepted').maybeSingle();
  if (!accepted) return NextResponse.json({ item: { corrected: false }, corrected: false });
  const { data, error } = await admin.from('aggregation_scan_events').update({ scan_status: 'corrected', previous_scan_status: accepted.scan_status, correction_reason: reason, correction_request_id: requestId, corrected_by: context.userId, corrected_at: new Date().toISOString(), detail: `Corrected by operator: ${reason}` }).eq('company_id', context.companyId).eq('id', accepted.id).eq('scan_status', 'accepted').select('*').maybeSingle();
  if (error) return NextResponse.json({ error: 'Correction could not be recorded.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Scan changed while correction was being recorded.' }, { status: 409 });
  await admin.from('aggregation_sessions').update({ updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('id', sessionId);
  return NextResponse.json({ item: { ...data, corrected: true }, corrected: true });
}
