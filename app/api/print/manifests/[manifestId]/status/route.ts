import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, canUseLine, getCurrentUserRole, hasPermission, permissionError } from '@/lib/phase1/auth';
import { canTransitionShipmentPrintStatus } from '@/lib/traceability/shipment-documents';

export const runtime = 'nodejs';

export async function POST(req: Request, { params }: { params: Promise<{ manifestId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute')) return NextResponse.json({ error: 'Your role cannot change print job status.' }, { status: 403 });
  const { manifestId } = await params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const status = String(body?.status || '');
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const reason = body?.reason == null ? null : String(body.reason).trim();
  const agentResult = body?.agent_result === true;
  if (!['queued', 'sent_to_printer', 'printed', 'damaged', 'rejected', 'failed'].includes(status) || !requestId || requestId.length > 120 || (['damaged', 'rejected', 'failed'].includes(status) && !reason)) return NextResponse.json({ error: 'Status, request ID and a reason for failed/damaged/rejected are required' }, { status: 400 });
  if (['damaged', 'rejected'].includes(status) && !hasPermission(context, 'print.review')) return permissionError('FORBIDDEN', 'This status change requires Line Supervisor or Plant Manager access.', 403, req);
  if (status === 'failed' && !hasPermission(context, 'print.review') && !(agentResult && hasPermission(context, 'print.execute'))) return permissionError('FORBIDDEN', 'Recording a printer failure requires Print execution access.', 403, req);
  const admin = getSupabaseAdmin();
  const { data: manifest, error: manifestError } = await admin.from('print_manifests').select('id,plant_id,production_line_id,status').eq('company_id', context.companyId).eq('id', manifestId).maybeSingle();
  if (manifestError) return NextResponse.json({ error: 'Unable to verify print job access.' }, { status: 500 });
  if (!manifest) return NextResponse.json({ error: 'Print manifest not found in this company.' }, { status: 404 });
  const role = getCurrentUserRole(context);
  if (!manifest.plant_id || !await canUsePlant(context, manifest.plant_id) || (role === 'line_supervisor' && !manifest.production_line_id) || (manifest.production_line_id && !await canUseLine(context, manifest.plant_id, manifest.production_line_id))) return permissionError('FORBIDDEN', 'You do not have access to this print job.', 403, req);
  if (['queued', 'sent_to_printer', 'printed', 'failed'].includes(status)) {
    const { data: existingEvent, error: existingEventError } = await admin.from('print_manifest_events').select('id').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
    if (existingEventError) return NextResponse.json({ error: 'Unable to check print status idempotency.' }, { status: 500 });
    if (!existingEvent && !canTransitionShipmentPrintStatus(String(manifest.status), status)) return NextResponse.json({ error: 'Print manifest cannot transition from its current state.' }, { status: 409 });
  }
  const { data, error } = await getSupabaseAdmin().rpc('phase3_transition_print_manifest', {
    p_company_id: context.companyId, p_manifest_id: manifestId, p_status: status, p_request_id: requestId,
    p_actor_id: context.userId, p_reason: reason, p_event_time: new Date().toISOString(),
  });
  if (error) {
    if (error.message.includes('PRINT_MANIFEST_NOT_FOUND')) return NextResponse.json({ error: 'Print manifest not found in this company' }, { status: 404 });
    if (error.message.includes('IDEMPOTENCY_CONFLICT')) return NextResponse.json({ error: 'Request ID was reused with different print status details' }, { status: 409 });
    if (error.message.includes('INVALID_PRINT_STATE')) return NextResponse.json({ error: 'Print manifest cannot transition from its current state' }, { status: 409 });
    return NextResponse.json({ error: 'Could not update print status' }, { status: 500 });
  }
  return NextResponse.json({ item: data });
}
