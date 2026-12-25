import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyIdFromRequest } from '@/lib/company/resolve';
import { hashRequestBody } from '@/lib/user/idempotency';

type Endpoint = 'unit_create' | 'sscc_generate';
const reply = (code: string, message: string, status: number) =>
  NextResponse.json({ success: false, error: { code, message } }, { status });

// The INSERT's unique constraint, not a preflight SELECT, arbitrates ownership.
// Never release a claim on timeout or error: the underlying write may have committed.
export function generationOperation(endpoint: Endpoint, generate: (req: Request) => Promise<Response>) {
  return async function POST(req: Request): Promise<Response> {
    try {
      const server = await supabaseServer();
      const { data: { user }, error: authError } = await server.auth.getUser();
      if (authError || !user) return reply('UNAUTHORIZED', 'Unauthorized', 401);
      const companyId = await resolveCompanyIdFromRequest(req);
      if (!companyId) return reply('UNAUTHORIZED', 'Unauthorized', 401);
      const key = (req.headers.get('idempotency-key') || req.headers.get('x-idempotency-key') || '').trim();
      if (!key || key.length > 128) return reply('REQUEST_ID_REQUIRED', 'Idempotency-Key is required (maximum 128 characters)', 400);
      let body: unknown;
      try { body = await req.clone().json(); } catch { return reply('VALIDATION_ERROR', 'Invalid JSON', 400); }
      const hash = hashRequestBody(body);
      const db = getSupabaseAdmin();
      const claim = await db.from('generation_operations').insert({
        company_id: companyId, actor_id: user.id, endpoint,
        request_id: key, request_hash: hash,
      }).select('id').single();
      if (claim.error) {
        if (claim.error.code !== '23505') return reply('OPERATION_UNAVAILABLE', 'Unable to claim request; retry with the same request ID', 503);
        const existing = await db.from('generation_operations')
          .select('actor_id, endpoint, request_hash, state, response_status, response_json')
          .eq('company_id', companyId).eq('request_id', key).maybeSingle();
        if (existing.error || !existing.data) return reply('OPERATION_UNAVAILABLE', 'Unable to read request; retry with the same request ID', 503);
        const row = existing.data;
        if (row.actor_id !== user.id || row.endpoint !== endpoint || row.request_hash !== hash) {
          return reply('IDEMPOTENCY_CONFLICT', 'Request ID was already used for another operation', 409);
        }
        if (row.state === 'completed') return NextResponse.json(row.response_json, { status: row.response_status });
        return reply('OPERATION_IN_PROGRESS', 'Request is processing or requires reconciliation; retain this request ID', 409);
      }
      if (!claim.data?.id) return reply('OPERATION_UNAVAILABLE', 'Request outcome unknown; retain this request ID', 503);

      // Normalize both accepted header aliases so all downstream records use the same ID.
      const headers = new Headers(req.headers);
      headers.set('Idempotency-Key', key);
      const response = await generate(new Request(req, { headers }));
      const payload = await response.clone().json();
      const stored = await db.from('generation_operations').update({
        state: 'completed', response_status: response.status, response_json: payload,
        completed_at: new Date().toISOString(),
      }).eq('id', claim.data.id).eq('company_id', companyId).eq('state', 'processing').select('id').single();
      if (stored.error || !stored.data) return reply('OPERATION_RECONCILIATION_REQUIRED', 'Result could not be recorded; retain this request ID', 503);
      return response;
    } catch {
      return reply('OPERATION_RECONCILIATION_REQUIRED', 'Request outcome requires reconciliation; retain this request ID', 503);
    }
  };
}
