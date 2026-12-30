import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SIGNATURE_MAX_SKEW_SECONDS = 5 * 60;
const ALLOWED_EVENT_TYPES = new Set(['agent.status','device.discovered','device.status','print.queued','print.sent','print.printed','print.failed','scan.received','scan.verified','reject.triggered','aggregation.event','plc.input','plc.output']);

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function readBoundedBody(req: Request) {
  const declaredSize = Number(req.headers.get('content-length') || 0);
  if (declaredSize > MAX_BODY_BYTES) return null;
  const reader = req.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    byteLength += value.byteLength;
    if (byteLength > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

export async function POST(req: Request) {
  const authorization = req.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const timestamp = req.headers.get('x-rxtrace-agent-timestamp') || '';
  const signature = req.headers.get('x-rxtrace-agent-signature') || '';
  if (token.length < 40 || token.length > 200 || !/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return error('Local Line Agent authentication is required.', 401);
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > SIGNATURE_MAX_SKEW_SECONDS) return error('Signed request has expired. Check the agent clock and retry.', 401);

  const rawBody = await readBoundedBody(req);
  if (rawBody === null) return error('Event upload is too large.', 413);
  const expected = createHmac('sha256', token).update(`${timestamp}.${rawBody}`).digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, 'hex'); } catch { return error('Signed request is invalid.', 401); }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return error('Signed request is invalid.', 401);

  let body: Record<string, unknown>;
  try { body = JSON.parse(rawBody) as Record<string, unknown>; } catch { return error('Invalid event payload.', 400); }
  if (!Array.isArray(body.events) || body.events.length > 100) return error('Upload up to 100 events at a time.', 400);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const admin = getSupabaseAdmin();
  const { data: agent, error: agentError } = await admin.from('phase61_line_agents')
    .select('id').eq('token_hash', tokenHash).eq('status', 'active').maybeSingle();
  if (agentError) return error('Unable to verify Local Line Agent credentials.', 503);
  if (!agent) return error('Local Line Agent credentials are no longer active.', 401);

  const normalizedEvents = body.events.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const event = value as Record<string, unknown>;
    if (typeof event.event_id !== 'string' || !event.event_id.trim() || event.event_id.length > 160
      || typeof event.event_type !== 'string' || !ALLOWED_EVENT_TYPES.has(event.event_type) || typeof event.occurred_at !== 'string'
      || Number.isNaN(Date.parse(event.occurred_at))
      || (event.device_id != null && (typeof event.device_id !== 'string' || event.device_id.length > 160))
      || (event.request_id != null && (typeof event.request_id !== 'string' || event.request_id.length > 160))
      || (event.payload != null && (typeof event.payload !== 'object' || Array.isArray(event.payload)))
      || Buffer.byteLength(JSON.stringify(event.payload || {}), 'utf8') > 32_768) return null;
    return {
      event_id: event.event_id.trim(), event_type: event.event_type,
      occurred_at: event.occurred_at, device_id: event.device_id || null,
      request_id: event.request_id || null, payload: event.payload || {},
    };
  });
  if (normalizedEvents.some((event) => event === null)) return error('One or more events are malformed.', 400);

  const { data, error: ingestError } = await admin.rpc('phase61_ingest_line_agent_events', {
    p_agent_id: agent.id,
    p_events: normalizedEvents,
  });
  if (ingestError?.message.includes('LINE_AGENT_EVENT_IDEMPOTENCY_CONFLICT')) return error('An event ID was replayed with different event details.', 409);
  if (ingestError) return error('Unable to synchronize local events. The agent will retry.', 503);
  return NextResponse.json(data);
}
