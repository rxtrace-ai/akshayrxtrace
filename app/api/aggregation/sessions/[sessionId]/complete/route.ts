import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant, canUseLine, canAccessTraceCode, hasPermission, getCurrentUserRole } from '@/lib/phase1/auth';
import { mutationLevelForParent } from '@/lib/aggregation/session';

export const runtime = 'nodejs';

export async function POST(_req: Request, route: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1ScanContext(_req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot close aggregation sessions.' }, { status: 403 });
  const { sessionId } = await route.params;
  const admin = getSupabaseAdmin();
  const { data: session } = await admin.from('aggregation_sessions').select('*').eq('id', sessionId).eq('company_id', context.companyId).maybeSingle();
  if (!session) return NextResponse.json({ error: 'Aggregation session not found' }, { status: 404 });
  if (session.status === 'reconciled') return NextResponse.json({ item: session, duplicate: true });
  if (session.status !== 'open') return NextResponse.json({ error: 'Aggregation session is closed' }, { status: 409 });
  if (!await canUsePlant(context, session.plant_id)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const role = getCurrentUserRole(context);
  if ((role === 'operator' || role === 'line_supervisor') && !session.production_line_id) return NextResponse.json({ error: 'This session has no production-line assignment. Ask a Plant Manager to review it.' }, { status: 403 });
  if (session.production_line_id && !await canUseLine(context, session.plant_id, session.production_line_id)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  if (!await canAccessTraceCode(context, session.parent_code)) return NextResponse.json({ error: 'You do not have access to this parent code.' }, { status: 403 });
  const { data: events, error: eventError } = await admin.from('aggregation_scan_events').select('code,scan_status').eq('company_id', context.companyId).eq('session_id', sessionId).eq('scan_status', 'accepted').order('scanned_at');
  if (eventError) return NextResponse.json({ error: 'Unable to reconcile scan history' }, { status: 500 });
  const children = (events || []).map((event: any) => event.code);
  if (!children.length) return NextResponse.json({ error: 'No accepted child scans to reconcile' }, { status: 400 });
  for (const code of children) if (!await canAccessTraceCode(context, code)) return NextResponse.json({ error: 'You do not have access to one or more scanned codes.' }, { status: 403 });
  if (session.expected_child_count != null && children.length !== session.expected_child_count) {
    return NextResponse.json({ error: 'Scanned child count does not match expected quantity', expected: session.expected_child_count, scanned: children.length }, { status: 409 });
  }
  const level = mutationLevelForParent(session.parent_level);
  const { error } = await admin.rpc('phase1_aggregate_with_event', {
    p_company_id: context.companyId, p_level: level, p_parent_code: session.parent_code, p_child_codes: children,
    p_action: 'ADD', p_reason: null, p_request_id: `aggregation-session:${session.id}`, p_actor_id: context.userId,
    p_device_id: context.handsetId || null, p_plant_id: session.plant_id, p_event_time: new Date().toISOString(),
  });
  if (error) return NextResponse.json({ error: error.message.includes('ALREADY_AGGREGATED') ? 'One or more child codes are already assigned to another parent' : 'Aggregation could not be reconciled' }, { status: 409 });
  if (session.production_line_id) {
    const { error: scopeError } = await admin.from('traceability_events').update({ production_line_id: session.production_line_id })
      .eq('company_id', context.companyId).eq('event_type', 'aggregation').eq('request_id', `aggregation-session:${session.id}`);
    if (scopeError) return NextResponse.json({ error: 'Aggregation completed; its production-line assignment needs reconciliation. Retry this action.' }, { status: 503 });
  }
  const { data: updated, error: updateError } = await admin.from('aggregation_sessions').update({ status: 'reconciled', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('id', sessionId).eq('status', 'open').select('*').maybeSingle();
  if (updateError || !updated) return NextResponse.json({ error: 'Aggregation committed; session status update requires reconciliation' }, { status: 500 });
  return NextResponse.json({ item: updated, child_count: children.length });
}
