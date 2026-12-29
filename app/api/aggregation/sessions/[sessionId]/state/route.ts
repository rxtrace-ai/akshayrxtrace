import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant, canUseLine, hasPermission, getCurrentUserRole } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function POST(req: Request, route: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot change aggregation sessions.' }, { status: 403 });
  const { sessionId } = await route.params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const action = String(body?.action || '');
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  if (!['pause','resume','cancel'].includes(action) || !requestId || requestId.length > 160) return NextResponse.json({ error: 'A valid action and request ID are required' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: session } = await admin.from('aggregation_sessions').select('id,plant_id,production_line_id').eq('company_id', context.companyId).eq('id', sessionId).maybeSingle();
  if (!session) return NextResponse.json({ error: 'Aggregation session not found' }, { status: 404 });
  if (!await canUsePlant(context, session.plant_id)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const role = getCurrentUserRole(context);
  if ((role === 'operator' || role === 'line_supervisor') && !session.production_line_id) return NextResponse.json({ error: 'This session has no production-line assignment. Ask a Plant Manager to review it.' }, { status: 403 });
  if (session.production_line_id && !await canUseLine(context, session.plant_id, session.production_line_id)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  const { data, error } = await admin.rpc('phase1_transition_aggregation_session', {
    p_company_id: context.companyId,p_session_id: sessionId,p_action: action,p_request_id: requestId,
    p_actor_id: context.userId,p_device_id: context.handsetId || null,p_event_time: new Date().toISOString(),
  });
  if (error) {
    if (error.message.includes('SESSION_NOT_FOUND')) return NextResponse.json({ error: 'Aggregation session not found' }, { status: 404 });
    if (error.message.includes('IDEMPOTENCY_CONFLICT')) return NextResponse.json({ error: 'Request ID was reused with a different session action' }, { status: 409 });
    if (error.message.includes('INVALID_SESSION_STATE')) return NextResponse.json({ error: 'Session cannot perform that action in its current state' }, { status: 409 });
    return NextResponse.json({ error: 'Session state could not be updated' }, { status: 500 });
  }
  return NextResponse.json({ item: data });
}
