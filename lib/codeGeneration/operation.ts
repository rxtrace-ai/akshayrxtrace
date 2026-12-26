import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyIdFromRequest } from '@/lib/company/resolve';
import { hashRequestBody } from '@/lib/user/idempotency';
import { reconcileUnitAttempt } from '@/lib/codeGeneration/reconcile';

type Endpoint = 'unit_create' | 'sscc_generate';
const STALE_CLAIM_MS = 20 * 60 * 1000;
const reply = (code: string, message: string, status: number, requestId: string | null) =>
  NextResponse.json({ success: false, request_id: requestId, error: { code, message, request_id: requestId } }, { status });

function withRequestId(payload: unknown, requestId: string) {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? { ...payload, request_id: requestId }
    : { success: false, request_id: requestId, error: { code: 'INVALID_RESPONSE', message: 'Generation returned an invalid response' } };
}

// The INSERT's unique constraint, not a preflight SELECT, arbitrates ownership.
// A stale claim is reused only after checking all request-linked side effects.
export function generationOperation(endpoint: Endpoint, generate: (req: Request) => Promise<Response>) {
  return async function POST(req: Request): Promise<Response> {
    const key = (req.headers.get('idempotency-key') || req.headers.get('x-idempotency-key') || '').trim();
    try {
      const server = await supabaseServer();
      const { data: { user }, error: authError } = await server.auth.getUser();
      if (authError || !user) return reply('UNAUTHORIZED', 'Unauthorized', 401, key || null);
      const companyId = await resolveCompanyIdFromRequest(req);
      if (!companyId) return reply('UNAUTHORIZED', 'Unauthorized', 401, key || null);
      if (!key || key.length > 128) return reply('REQUEST_ID_REQUIRED', 'Idempotency-Key is required (maximum 128 characters)', 400, key || null);
      let body: unknown;
      try { body = await req.clone().json(); } catch { return reply('VALIDATION_ERROR', 'Invalid JSON', 400, key); }
      if (body && typeof body === 'object' && 'request_id' in body && (body as { request_id: unknown }).request_id !== key) {
        return reply('REQUEST_ID_MISMATCH', 'Request ID in payload does not match Idempotency-Key', 400, key);
      }
      const hash = hashRequestBody(body);
      const db = getSupabaseAdmin();
      const quantity = Number((body as { quantity?: unknown } | null)?.quantity);
      const claimedAt = new Date().toISOString();
      const claim = await db.from('generation_operations').insert({
        company_id: companyId, actor_id: user.id, endpoint,
        request_id: key, request_hash: hash, lease_at: claimedAt,
      }).select('id').single();
      let operationId = claim.data?.id as string | undefined;
      if (claim.error) {
        if (claim.error.code !== '23505') return reply('OPERATION_UNAVAILABLE', 'Unable to claim request; retry with the same request ID', 503, key);
        const existing = await db.from('generation_operations')
          .select('id, actor_id, endpoint, request_hash, state, response_status, response_json, created_at, lease_at')
          .eq('company_id', companyId).eq('request_id', key).maybeSingle();
        if (existing.error || !existing.data) return reply('OPERATION_UNAVAILABLE', 'Unable to read request; retry with the same request ID', 503, key);
        const row = existing.data;
        if (row.actor_id !== user.id || row.endpoint !== endpoint || row.request_hash !== hash) {
          return reply('IDEMPOTENCY_CONFLICT', 'Request ID was already used for another operation', 409, key);
        }
        if (row.state === 'completed') return NextResponse.json(withRequestId(row.response_json, key), { status: row.response_status });
        if (row.state === 'failed' && endpoint === 'unit_create') return reply('REQUEST_ALREADY_FAILED', 'This request already failed. Start a new generation request.', 409, key);
        if (endpoint !== 'unit_create') return reply('OPERATION_IN_PROGRESS', 'Request is processing; retry with the same request ID', 409, key);
        const leaseTime = Date.parse(row.lease_at || row.created_at);
        if (row.state === 'processing' && (!Number.isFinite(leaseTime) || Date.now() - leaseTime < STALE_CLAIM_MS)) {
          return reply('OPERATION_IN_PROGRESS', 'Request is still processing; retry with the same request ID shortly', 409, key);
        }
        const evidence = await reconcileUnitAttempt(db, companyId, user.id, key, hash, quantity);
        if (evidence.kind === 'uncertain') return reply('OPERATION_RECONCILIATION_REQUIRED', 'Labels or quota may have changed; keep this request ID for reconciliation', 503, key);
        const patch = evidence.kind === 'complete'
          ? { state: 'completed', response_status: evidence.status, response_json: withRequestId(evidence.payload, key), completed_at: new Date().toISOString() }
          : { state: 'processing', lease_at: claimedAt };
        let cas = db.from('generation_operations').update(patch).eq('id', row.id).eq('company_id', companyId).eq('state', row.state);
        cas = row.lease_at ? cas.eq('lease_at', row.lease_at) : cas.is('lease_at', null);
        const recovered = await cas.select('id').maybeSingle();
        if (recovered.error) return reply('OPERATION_UNAVAILABLE', 'Unable to recover request; retry with the same request ID', 503, key);
        if (!recovered.data) return reply('OPERATION_IN_PROGRESS', 'Another retry claimed this request; retry with the same request ID shortly', 409, key);
        if (evidence.kind === 'complete') return NextResponse.json(withRequestId(evidence.payload, key), { status: evidence.status });
        operationId = row.id;
      }
      if (!operationId) return reply('OPERATION_UNAVAILABLE', 'Request outcome unknown; retain this request ID', 503, key);

      // Normalize both accepted header aliases so all downstream records use the same ID.
      const headers = new Headers(req.headers);
      headers.set('Idempotency-Key', key);
      let response: Response;
      try {
        // Forward the parsed payload as a fresh body. Reusing an incoming
        // streaming Request can fail after its clone has been read on the
        // deployed runtime, before the generator reaches any database write.
        response = await generate(new Request(req.url, {
          method: req.method,
          headers,
          body: JSON.stringify(body),
        }));
      } catch {
        if (endpoint === 'unit_create') {
          const evidence = await reconcileUnitAttempt(db, companyId, user.id, key, hash, quantity);
          if (evidence.kind === 'complete') {
            response = NextResponse.json(evidence.payload, { status: evidence.status });
          } else if (evidence.kind === 'retry') {
            const failed = await db.from('generation_operations').update({ state: 'failed' })
              .eq('id', operationId).eq('company_id', companyId).eq('state', 'processing').eq('lease_at', claimedAt)
              .select('id').maybeSingle();
            if (!failed.error && failed.data) return reply('GENERATION_FAILED', 'No labels or quota were committed. Start a new generation request.', 503, key);
            return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key);
          } else {
            return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key);
          }
        } else {
          return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key);
        }
      }
      let payload = withRequestId(await response.clone().json(), key);
      let status = response.status;
      if (status >= 400 && status < 500) {
        const failed = await db.from('generation_operations').update({ state: 'failed' })
          .eq('id', operationId).eq('company_id', companyId).eq('state', 'processing').eq('lease_at', claimedAt)
          .select('id').maybeSingle();
        if (failed.error || !failed.data) {
          return reply('OPERATION_RECONCILIATION_REQUIRED', 'The failed request could not be recorded yet; retain this request ID until the outcome is confirmed', 503, key);
        }
        return NextResponse.json(payload, { status });
      }
      if (endpoint === 'unit_create' && response.status >= 500) {
        const evidence = await reconcileUnitAttempt(db, companyId, user.id, key, hash, quantity);
        if (evidence.kind === 'retry') {
          const failed = await db.from('generation_operations').update({ state: 'failed' })
            .eq('id', operationId).eq('company_id', companyId).eq('state', 'processing').eq('lease_at', claimedAt)
            .select('id').maybeSingle();
          if (failed.error || !failed.data) return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key);
          return NextResponse.json(payload, { status: response.status });
        }
        if (evidence.kind === 'uncertain') return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key);
        if (evidence.kind === 'complete') {
          payload = withRequestId(evidence.payload, key);
          status = evidence.status;
        }
      }
      const stored = await db.from('generation_operations').update({
        state: 'completed', response_status: status, response_json: payload,
        completed_at: new Date().toISOString(),
      }).eq('id', operationId).eq('company_id', companyId).eq('state', 'processing').eq('lease_at', claimedAt).select('id').single();
      if (stored.error || !stored.data) return reply('OPERATION_RECONCILIATION_REQUIRED', 'Result could not be recorded; retain this request ID', 503, key);
      return NextResponse.json(payload, { status });
    } catch {
      return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key || null);
    }
  };
}
