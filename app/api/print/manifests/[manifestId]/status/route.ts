import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, hasPermission } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function POST(req: Request, { params }: { params: Promise<{ manifestId: string }> }) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute')) return NextResponse.json({ error: 'Your role cannot change print job status.' }, { status: 403 });
  const { manifestId } = await params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const status = String(body?.status || '');
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const reason = body?.reason == null ? null : String(body.reason).trim();
  if (!['queued', 'sent_to_printer', 'printed', 'damaged', 'rejected', 'failed'].includes(status) || !requestId || requestId.length > 120 || (['damaged', 'rejected', 'failed'].includes(status) && !reason)) return NextResponse.json({ error: 'Status, request ID and a reason for failed/damaged/rejected are required' }, { status: 400 });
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
