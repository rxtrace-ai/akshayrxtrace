import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyIdFromRequest } from '@/lib/company/resolve';
import { hashRequestBody } from '@/lib/user/idempotency';

type Endpoint = 'unit_create' | 'sscc_generate';
const reply = (code: string, message: string, status: number, requestId: string | null) =>
  NextResponse.json({ success: false, request_id: requestId, error: { code, message, request_id: requestId } }, { status });

function withRequestId(payload: unknown, requestId: string) {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? { ...payload, request_id: requestId }
    : { success: false, request_id: requestId, error: { code: 'INVALID_RESPONSE', message: 'Generation returned an invalid response' } };
}

// The INSERT's unique constraint, not a preflight SELECT, arbitrates ownership.
// Never release a claim on timeout or error: the underlying write may have committed.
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
      const claim = await db.from('generation_operations').insert({
        company_id: companyId, actor_id: user.id, endpoint,
        request_id: key, request_hash: hash,
      }).select('id').single();
      if (claim.error) {
        if (claim.error.code !== '23505') return reply('OPERATION_UNAVAILABLE', 'Unable to claim request; retry with the same request ID', 503, key);
        const existing = await db.from('generation_operations')
          .select('actor_id, endpoint, request_hash, state, response_status, response_json')
          .eq('company_id', companyId).eq('request_id', key).maybeSingle();
        if (existing.error || !existing.data) return reply('OPERATION_UNAVAILABLE', 'Unable to read request; retry with the same request ID', 503, key);
        const row = existing.data;
        if (row.actor_id !== user.id || row.endpoint !== endpoint || row.request_hash !== hash) {
          return reply('IDEMPOTENCY_CONFLICT', 'Request ID was already used for another operation', 409, key);
        }
        if (row.state === 'completed') return NextResponse.json(withRequestId(row.response_json, key), { status: row.response_status });
        return reply('OPERATION_IN_PROGRESS', 'Request is processing or requires reconciliation; retain this request ID', 409, key);
      }
      if (!claim.data?.id) return reply('OPERATION_UNAVAILABLE', 'Request outcome unknown; retain this request ID', 503, key);

      // Normalize both accepted header aliases so all downstream records use the same ID.
      const headers = new Headers(req.headers);
      headers.set('Idempotency-Key', key);
      const response = await generate(new Request(req, { headers }));
      const payload = withRequestId(await response.clone().json(), key);
      const stored = await db.from('generation_operations').update({
        state: 'completed', response_status: response.status, response_json: payload,
        completed_at: new Date().toISOString(),
      }).eq('id', claim.data.id).eq('company_id', companyId).eq('state', 'processing').select('id').single();
      if (stored.error || !stored.data) return reply('OPERATION_RECONCILIATION_REQUIRED', 'Result could not be recorded; retain this request ID', 503, key);
      return NextResponse.json(payload, { status: response.status });
    } catch {
      return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503, key || null);
    }
  };
}
