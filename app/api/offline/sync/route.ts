import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { phase1ScanContext, canUseLine, canAccessTraceCode, type Phase1Context } from '@/lib/phase1/auth';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { POST as recordAggregationScan } from '@/app/api/aggregation/sessions/[sessionId]/scans/route';
import { POST as completeAggregationSession } from '@/app/api/aggregation/sessions/[sessionId]/complete/route';
import { POST as transitionAggregationSession } from '@/app/api/aggregation/sessions/[sessionId]/state/route';
import { POST as transitionShipment } from '@/app/api/shipments/[shipmentId]/[transition]/route';

export const runtime = 'nodejs';

type SyncEvent = {
  event_id: string;
  device_id?: string | null;
  local_session_id?: string | null;
  type: 'aggregation_session_start' | 'aggregation_scan' | 'aggregation_session_state' | 'aggregation_session_complete' | 'shipment_transition';
  entity_id?: string | null;
  plant_id?: string | null;
  occurred_at: string;
  payload: Record<string, unknown>;
};

function responseJson(response: Response) {
  return response.json().catch(() => ({}));
}

function makeSubrequest(req: Request, url: string, body: unknown) {
  const headers = new Headers(req.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new Request(url, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function processEvent(req: Request, event: SyncEvent, context: Phase1Context) {
  const admin = getSupabaseAdmin();
  const { companyId, userId: actorId, handsetId } = context;
  const localSessionId = String(event.local_session_id || '').trim() || null;
  if (event.type === 'aggregation_session_start') {
    if (!localSessionId) return { status: 'conflict' as const, response: { error: 'Offline session ID is required.' } };
    const parentLevel = String(event.payload.parent_level || '');
    const parentCode = String(event.payload.parent_code || '').trim();
    const plantId = event.plant_id ? String(event.plant_id) : null;
    const lineId = typeof event.payload.production_line_id === 'string' ? event.payload.production_line_id : null;
    const expectedBatch = String(event.payload.expected_batch || '').trim() || null;
    const expectedSkuCode = String(event.payload.expected_sku_code || '').trim() || null;
    const expectedCount = event.payload.expected_child_count;
    if (!['box', 'carton', 'pallet'].includes(parentLevel) || !parentCode || parentCode.length > 128 ||
        (expectedCount != null && (!Number.isInteger(expectedCount) || Number(expectedCount) < 0 || Number(expectedCount) > 100000)) || (expectedSkuCode && !expectedBatch) || !lineId) {
      return { status: 'conflict' as const, response: { error: 'Invalid offline parent session details.' } };
    }
    if (!await canUseLine(context, plantId, lineId)) {
      return { status: 'conflict' as const, response: { error: 'You do not have access to this production line.' } };
    }
    if (!await canAccessTraceCode(context, parentCode)) return { status: 'conflict' as const, response: { error: 'You do not have access to this parent code.' } };
    const table = parentLevel === 'box' ? 'boxes' : parentLevel === 'carton' ? 'cartons' : 'pallets';
    const { data: parent, error: parentError } = await admin.from(table).select('id,sku_id').eq('company_id', companyId).eq('sscc', parentCode).maybeSingle();
    if (parentError || !parent) return { status: 'conflict' as const, response: { error: 'Parent code was not found in this company.' } };
    if (expectedSkuCode) {
      const { data: parentSku } = parent.sku_id ? await admin.from('skus').select('sku_code').eq('company_id', companyId).eq('id', parent.sku_id).maybeSingle() : { data: null };
      if (parentSku?.sku_code !== expectedSkuCode) return { status: 'conflict' as const, response: { error: 'Parent code does not match the selected SKU.' } };
    }
    if (expectedSkuCode && expectedBatch) {
      const { data: masters, error: masterError } = await admin.from('unit_sku_master').select('id').eq('company_id', companyId).eq('sku_code', expectedSkuCode).eq('batch', expectedBatch).is('deleted_at', null).limit(1);
      const master = masters?.[0];
      if (masterError || !master) return { status: 'conflict' as const, response: { error: 'Selected SKU and batch are no longer available in this company.' } };
    }
    let { data: session } = await admin.from('aggregation_sessions').select('id,status,created_by').eq('company_id', companyId).eq('offline_session_id', localSessionId).maybeSingle();
    if (session && session.created_by !== actorId) return { status: 'conflict' as const, response: { error: 'Offline session ID belongs to another user or handset.' } };
    if (!session) {
      const { data: created, error } = await admin.from('aggregation_sessions').insert({
        company_id: companyId, plant_id: plantId, production_line_id: lineId, parent_level: parentLevel, parent_code: parentCode,
        expected_batch: expectedBatch, expected_sku_code: expectedSkuCode, expected_child_count: expectedCount == null ? null : Number(expectedCount),
        created_by: actorId, offline_session_id: localSessionId,
      }).select('id,status,created_by').single();
      if (error?.code === '23505') {
        const replay = await admin.from('aggregation_sessions').select('id,status,created_by').eq('company_id', companyId).eq('offline_session_id', localSessionId).maybeSingle();
        if (replay.data && replay.data.created_by !== actorId) return { status: 'conflict' as const, response: { error: 'Offline session ID belongs to another user or handset.' } };
        session = replay.data;
      } else if (error || !created) return { status: 'failed' as const, response: { error: 'Offline aggregation session could not be created.' } };
      else session = created;
    }
    if (!session) return { status: 'failed' as const, response: { error: 'Offline aggregation session needs reconciliation.' } };
    return { status: 'synced' as const, serverSessionId: session.id, response: { session_id: session.id, status: session.status, duplicate: true } };
  }

  if (event.type === 'aggregation_scan') {
    if (!localSessionId) return { status: 'conflict' as const, response: { error: 'Offline session ID is required.' } };
    const { data: session, error } = await admin.from('aggregation_sessions').select('id').eq('company_id', companyId).eq('offline_session_id', localSessionId).eq('created_by', actorId).maybeSingle();
    if (error || !session) return { status: 'conflict' as const, response: { error: 'Server aggregation session is missing. Sync its session-start event first.' } };
    const nested = await recordAggregationScan(makeSubrequest(req, new URL(`/api/aggregation/sessions/${session.id}/scans`, req.url).toString(), {
      code: String(event.payload.code || ''),
      packaging_level: String(event.payload.packaging_level || ''),
      batch: event.payload.batch || null,
      idempotency_key: event.event_id,
    }), { params: Promise.resolve({ sessionId: session.id }) });
    const payload = await responseJson(nested);
    if ((nested.ok || nested.status === 422) && payload.item) {
      return { status: 'synced' as const, serverSessionId: session.id, response: { ...payload, accepted: payload.item.scan_status === 'accepted' } };
    }
    return { status: nested.status === 409 || nested.status === 404 ? 'conflict' as const : 'failed' as const, serverSessionId: session.id, response: payload };
  }

  if (event.type === 'aggregation_session_complete') {
    if (!localSessionId) return { status: 'conflict' as const, response: { error: 'Offline session ID is required.' } };
    const { data: session, error } = await admin.from('aggregation_sessions').select('id').eq('company_id', companyId).eq('offline_session_id', localSessionId).eq('created_by', actorId).maybeSingle();
    if (error || !session) return { status: 'conflict' as const, response: { error: 'Server aggregation session is missing. Sync its session-start event first.' } };
    const nested = await completeAggregationSession(makeSubrequest(req, new URL(`/api/aggregation/sessions/${session.id}/complete`, req.url).toString(), {}), { params: Promise.resolve({ sessionId: session.id }) });
    const payload = await responseJson(nested);
    return nested.ok ? { status: 'synced' as const, serverSessionId: session.id, response: payload } : { status: nested.status === 404 || nested.status === 409 ? 'conflict' as const : 'failed' as const, serverSessionId: session.id, response: payload };
  }

  if (event.type === 'aggregation_session_state') {
    if (!localSessionId) return { status: 'conflict' as const, response: { error: 'Offline session ID is required.' } };
    const action = String(event.payload.action || '');
    if (!['pause', 'resume'].includes(action)) return { status: 'conflict' as const, response: { error: 'Invalid aggregation session state action.' } };
    const { data: session, error } = await admin.from('aggregation_sessions').select('id').eq('company_id', companyId).eq('offline_session_id', localSessionId).eq('created_by', actorId).maybeSingle();
    if (error || !session) return { status: 'conflict' as const, response: { error: 'Server aggregation session is missing. Sync its session-start event first.' } };
    const nested = await transitionAggregationSession(makeSubrequest(req, new URL(`/api/aggregation/sessions/${session.id}/state`, req.url).toString(), { action, request_id: event.event_id }), { params: Promise.resolve({ sessionId: session.id }) });
    const payload = await responseJson(nested);
    return nested.ok ? { status: 'synced' as const, serverSessionId: session.id, response: payload } : { status: nested.status === 404 || nested.status === 409 ? 'conflict' as const : 'failed' as const, serverSessionId: session.id, response: payload };
  }

  if (event.type === 'shipment_transition') {
    const shipmentId = String(event.payload.shipment_id || event.entity_id || '').trim();
    const transition = String(event.payload.transition || '');
    if (!shipmentId || !['dispatch', 'receive'].includes(transition)) return { status: 'conflict' as const, response: { error: 'Invalid shipment transition.' } };
    const nested = await transitionShipment(makeSubrequest(req, new URL(`/api/shipments/${shipmentId}/${transition}`, req.url).toString(), { request_id: event.event_id, scanned_pallet_ssccs: event.payload.scanned_pallet_ssccs }), {
      params: Promise.resolve({ shipmentId, transition }),
    });
    const payload = await responseJson(nested);
    return nested.ok ? { status: 'synced' as const, response: payload } : { status: nested.status === 404 || nested.status === 409 ? 'conflict' as const : 'failed' as const, response: payload };
  }
  return { status: 'conflict' as const, response: { error: 'Unsupported offline event.' } };
}

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  const ids = new URL(req.url).searchParams.getAll('event_id').filter(Boolean).slice(0, 100);
  if (!ids.length) return NextResponse.json({ success: true, items: [] });
  let query = getSupabaseAdmin().from('offline_sync_events').select('event_id,event_type,sync_status,server_session_id,response_payload,last_error,attempt_count,updated_at').eq('company_id', context.companyId).in('event_id', ids);
  query = context.handsetId ? query.eq('handset_id', context.handsetId) : query.eq('actor_id', context.userId).is('handset_id', null);
  const { data, error } = await query;
  if (error) return NextResponse.json({ success: false, error: 'Unable to load sync status.' }, { status: 500 });
  return NextResponse.json({ success: true, items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  let body: { events?: SyncEvent[] };
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const events = Array.isArray(body.events) ? body.events : [];
  if (!events.length || events.length > 50 || events.some((event) => !event || typeof event.event_id !== 'string' || !event.event_id.trim() || event.event_id.length > 160 || !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload) || !['aggregation_session_start', 'aggregation_scan', 'aggregation_session_state', 'aggregation_session_complete', 'shipment_transition'].includes(event.type) || !Number.isFinite(Date.parse(event.occurred_at)))) {
    return NextResponse.json({ success: false, error: 'Provide 1–50 valid offline events.' }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  const outcomes = [];
  for (const event of events) {
    const eventHash = createHash('sha256').update(JSON.stringify({ type: event.type, local_session_id: event.local_session_id || null, entity_id: event.entity_id || null, plant_id: event.plant_id || null, device_id: event.device_id || null, payload: event.payload, occurred_at: event.occurred_at })).digest('hex');
    let { data: prior } = await admin.from('offline_sync_events').select('*').eq('company_id', context.companyId).eq('event_id', event.event_id).maybeSingle();
    let isNewEvent = !prior;
    if (prior?.request_hash && prior.request_hash !== eventHash) {
      outcomes.push({ event_id: event.event_id, status: 'conflict', error: 'Event ID was reused with different event details.' });
      continue;
    }
    if (prior && (context.handsetId ? prior.handset_id !== context.handsetId : prior.actor_id !== context.userId || Boolean(prior.handset_id))) {
      outcomes.push({ event_id: event.event_id, status: 'conflict', error: 'Event ID belongs to another user or handset.' });
      continue;
    }
    if (prior?.sync_status === 'synced') {
      outcomes.push({ event_id: event.event_id, status: 'synced', duplicate: true, response: prior.response_payload });
      continue;
    }
    if (!prior) {
      const { data: inserted, error } = await admin.from('offline_sync_events').insert({
        company_id: context.companyId, event_id: event.event_id, local_session_id: event.local_session_id || null,
        event_type: event.type, entity_id: event.entity_id || null, request_hash: eventHash, request_payload: event.payload,
        sync_status: 'processing', actor_id: context.handsetId ? null : context.userId, handset_id: context.handsetId || null,
        device_id: typeof event.device_id === 'string' ? event.device_id.slice(0, 160) : null,
        occurred_at: event.occurred_at,
      }).select('*').single();
      if (error?.code === '23505') {
        const replay = await admin.from('offline_sync_events').select('*').eq('company_id', context.companyId).eq('event_id', event.event_id).maybeSingle();
        prior = replay.data;
      } else if (error || !inserted) {
        outcomes.push({ event_id: event.event_id, status: 'failed', error: 'Could not record offline event for safe retry.' });
        continue;
      } else { prior = inserted; isNewEvent = true; }
    }
    if (prior?.sync_status === 'synced') {
      outcomes.push({ event_id: event.event_id, status: 'synced', duplicate: true, response: prior.response_payload });
      continue;
    }
    const result = await processEvent(req, event, context);
    const { error: updateError } = await admin.from('offline_sync_events').update({
      sync_status: result.status, server_session_id: 'serverSessionId' in result ? result.serverSessionId : null,
      response_payload: result.response, last_error: result.status === 'synced' ? null : String((result.response as any)?.error || result.status),
      attempt_count: isNewEvent ? 1 : Number(prior?.attempt_count || 0) + 1, updated_at: new Date().toISOString(),
      completed_at: result.status === 'synced' ? new Date().toISOString() : null,
    }).eq('company_id', context.companyId).eq('event_id', event.event_id);
    if (updateError) {
      outcomes.push({ event_id: event.event_id, status: 'failed', error: 'Server action finished but sync receipt needs reconciliation; retry this event ID.' });
      continue;
    }
    outcomes.push({ event_id: event.event_id, status: result.status, response: result.response });
  }
  return NextResponse.json({ success: outcomes.every((item) => item.status === 'synced'), items: outcomes });
}
