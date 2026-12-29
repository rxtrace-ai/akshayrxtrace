import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, hasPermission, phase1ScanContext } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

const levelMap = { unit: 'unit', box: 'box', carton: 'carton' } as const;

export async function POST(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.deaggregate')) return NextResponse.json({ error: 'Your role cannot deaggregate traceability items.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const level = String(body?.parent_level || '') as keyof typeof levelMap;
  const parent = String(body?.parent_code || '').trim();
  const children = Array.isArray(body?.child_codes) ? body.child_codes.map((value: unknown) => String(value).trim()) : [];
  const reason = String(body?.reason || '').trim();
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const plantId = String(body?.plant_id || ''), lineId = String(body?.production_line_id || '');
  if (!(level in levelMap) || !parent || !requestId || requestId.length > 160 || !reason || reason.length > 500 ||
      !plantId || !lineId || !children.length || children.length > 1000 || children.some((value: string) => !value) || new Set(children).size !== children.length) {
    return NextResponse.json({ error: 'A valid parent level, parent code, unique child codes, reason, plant, production line, and request ID are required' }, { status: 400 });
  }
  if (!await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  const { data, error } = await getSupabaseAdmin().rpc('phase1_aggregate_with_event', {
    p_company_id: context.companyId, p_level: levelMap[level], p_parent_code: parent,
    p_child_codes: children, p_action: 'DELETE', p_reason: reason, p_request_id: requestId,
    p_actor_id: context.userId, p_device_id: context.handsetId || null, p_plant_id: plantId,
    p_event_time: new Date().toISOString(),
  });
  if (error) {
    if (error.message.includes('AGGREGATION_NOT_FOUND')) return NextResponse.json({ error: 'Parent or child code was not found in this company' }, { status: 404 });
    if (error.message.includes('SHIPPED_HIERARCHY_LOCKED')) return NextResponse.json({ error: 'This hierarchy is linked to a shipment and cannot be changed' }, { status: 409 });
    if (error.message.includes('IDEMPOTENCY_CONFLICT')) return NextResponse.json({ error: 'Request ID was reused with different correction details' }, { status: 409 });
    if (error.message.includes('ALREADY_AGGREGATED')) return NextResponse.json({ error: 'One or more children are no longer linked to this parent' }, { status: 409 });
    return NextResponse.json({ error: 'Correction could not be recorded' }, { status: 500 });
  }
  await getSupabaseAdmin().from('traceability_events').update({ production_line_id: lineId })
    .eq('company_id', context.companyId).eq('event_type', 'aggregation').eq('request_id', requestId);
  return NextResponse.json({ success: true, duplicate: Boolean((data as any)?.duplicate), removed_count: Number((data as any)?.child_count || 0), parent_code: parent });
}
