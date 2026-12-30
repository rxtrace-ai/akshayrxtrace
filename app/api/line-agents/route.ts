import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { writeAuditEvent } from '@/lib/audit';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) {
    return NextResponse.json({ error: 'Your role cannot view production devices.' }, { status: 403 });
  }
  const params = new URL(req.url).searchParams;
  const plantId = params.get('plant_id');
  const lineId = params.get('production_line_id');
  if (plantId && !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied.' }, { status: 403 });
  if (lineId && (!plantId || !await canUseLine(context, plantId, lineId))) return NextResponse.json({ error: 'Production line access denied.' }, { status: 403 });

  const admin = getSupabaseAdmin();
  let query = admin.from('phase61_line_agents').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false });
  if (plantId) query = query.eq('plant_id', plantId);
  if (lineId) query = query.eq('production_line_id', lineId);
  const { data, error } = await query.limit(100);
  if (error) return NextResponse.json({ error: 'Unable to load local line agents.' }, { status: 500 });
  const visible = [];
  for (const agent of data || []) {
    if (await canUsePlant(context, agent.plant_id) && await canUseLine(context, agent.plant_id, agent.production_line_id)) visible.push(agent);
  }
  const agentIds = visible.map((agent) => agent.id);
  const { data: devices, error: deviceError } = agentIds.length
    ? await admin.from('phase61_line_agent_devices').select('id,agent_id,agent_device_id,category,manufacturer,model,connection_type,firmware,supported_formats,status,last_seen_at,error_code,friendly_error,details').eq('company_id', context.companyId).in('agent_id', agentIds).order('category').order('model')
    : { data: [], error: null };
  if (deviceError) return NextResponse.json({ error: 'Unable to load device status.' }, { status: 500 });
  return NextResponse.json({ items: visible.map(({ token_hash: _tokenHash, ...agent }) => ({
    ...agent,
    devices: (devices || []).filter((device) => device.agent_id === agent.id),
  })) });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.manage')) return NextResponse.json({ error: 'Your role cannot manage production devices.' }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  const agentId = String(body.agent_id || '').trim();
  if (!agentId) return NextResponse.json({ error: 'Agent ID is required.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: agent, error: lookupError } = await admin.from('phase61_line_agents')
    .select('id,name,plant_id,production_line_id,status').eq('company_id', context.companyId).eq('id', agentId).maybeSingle();
  if (lookupError) return NextResponse.json({ error: 'Unable to load local agent.' }, { status: 500 });
  if (!agent) return NextResponse.json({ error: 'Local agent was not found in this company.' }, { status: 404 });
  if (!await canUsePlant(context, agent.plant_id) || !await canUseLine(context, agent.plant_id, agent.production_line_id)) return NextResponse.json({ error: 'Production line access denied.' }, { status: 403 });
  const { error } = await admin.from('phase61_line_agents').update({ status: 'disabled', health_status: 'offline', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('id', agentId);
  if (error) return NextResponse.json({ error: 'Unable to disable local agent.' }, { status: 500 });
  try {
    await writeAuditEvent({
      context, action: 'hardware.agent_pairing.disabled', result: 'success', resourceType: 'line_agent', resourceId: agentId,
      plantId: agent.plant_id, productionLineId: agent.production_line_id, request: req,
      previousState: { status: agent.status }, newState: { status: 'disabled' },
    });
  } catch { console.warn('phase61_agent_disable_audit_failed', { agent_id: agentId }); }
  return NextResponse.json({ ok: true });
}
