import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid pairing request.' }, { status: 400 }); }
  const pairingCode = typeof body.pairing_code === 'string' ? body.pairing_code.trim() : '';
  const tokenHash = typeof body.token_hash === 'string' ? body.token_hash.trim().toLowerCase() : '';
  const installationId = typeof body.installation_id === 'string' ? body.installation_id.trim() : '';
  const agentName = typeof body.agent_name === 'string' ? body.agent_name.trim() : 'RxTrace Local Line Agent';
  if (pairingCode.length < 32 || pairingCode.length > 100 || !/^[a-f0-9]{64}$/.test(tokenHash)
    || !installationId || installationId.length > 160 || agentName.length > 120) {
    return NextResponse.json({ error: 'Pairing code or agent details are invalid.' }, { status: 400 });
  }
  const codeHash = createHash('sha256').update(pairingCode).digest('hex');
  const { data, error } = await getSupabaseAdmin().rpc('phase61_redeem_line_agent_pairing', {
    p_code_hash: codeHash,
    p_name: agentName || 'RxTrace Local Line Agent',
    p_installation_id: installationId,
    p_token_hash: tokenHash,
  });
  if (error) {
    if (error.message.includes('PAIRING_CODE_INVALID_OR_EXPIRED')) return NextResponse.json({ error: 'Pairing code is invalid, expired, or already used.' }, { status: 410 });
    if (error.message.includes('AGENT_INSTALLATION_ALREADY_PAIRED')) return NextResponse.json({ error: 'This Local Line Agent is already paired. Unpair it before pairing again.' }, { status: 409 });
    return NextResponse.json({ error: 'Unable to pair this Local Line Agent.' }, { status: 400 });
  }
  return NextResponse.json({ item: data });
}
