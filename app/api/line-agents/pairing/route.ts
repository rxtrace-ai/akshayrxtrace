import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context } from '@/lib/phase1/auth';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';
import { writeAuditEvent } from '@/lib/audit';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.manage')) return NextResponse.json({ error: 'Your role cannot pair production hardware.' }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }

  const scope = await resolveOperationalContext(req, {
    plantId: typeof body.plant_id === 'string' ? body.plant_id : null,
    lineId: typeof body.production_line_id === 'string' ? body.production_line_id : null,
    requirePlant: true,
    requireLine: true,
  });
  if (!scope.operationalContext) return scope.response!;
  const agentName = String(body.agent_name || 'RxTrace Local Line Agent').trim().slice(0, 120);
  if (!agentName) return NextResponse.json({ error: 'Enter a local agent name.' }, { status: 400 });

  const pairingCode = randomBytes(32).toString('base64url');
  const codeHash = createHash('sha256').update(pairingCode).digest('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const admin = getSupabaseAdmin();
  const { error } = await admin.from('phase61_line_agent_pairing_codes').insert({
    code_hash: codeHash,
    company_id: scope.operationalContext.companyId,
    plant_id: scope.operationalContext.plantId,
    production_line_id: scope.operationalContext.lineId,
    created_by: context.userId,
    agent_name: agentName,
    expires_at: expiresAt,
  });
  if (error) return NextResponse.json({ error: 'Unable to create a local agent pairing code.' }, { status: 500 });

  try {
    await writeAuditEvent({
      context,
      action: 'hardware.agent_pairing.created',
      result: 'success',
      resourceType: 'line_agent_pairing',
      resourceId: codeHash.slice(0, 16),
      plantId: scope.operationalContext.plantId,
      productionLineId: scope.operationalContext.lineId,
      request: req,
      metadata: { agent_name: agentName, expires_at: expiresAt },
    });
  } catch {
    console.warn('phase61_pairing_audit_write_failed');
  }
  return NextResponse.json({ pairing_code: pairingCode, expires_at: expiresAt, agent_name: agentName });
}
