import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, permissionError, type Phase1Context } from '@/lib/phase1/auth';
import { canAccessIntegrationScope, canViewIntegrationHub } from '@/lib/integrations/hubAccess';

export const INTEGRATION_COLUMNS = 'id,company_id,provider_key,category,country_code,regulatory_scope,display_name,environment,auth_strategy,api_version,endpoint_url,capabilities,sync_direction,sync_modes,webhook_enabled,polling_interval_seconds,retry_policy,rate_limit,adapter_version,plant_id,production_line_id,warehouse_code,status,last_connection_status,last_connection_checked_at,last_successful_sync_at,last_failed_sync_at,created_by,updated_by,created_at,updated_at';

export async function requireHubContext(request: Request) {
  const result = await phase1Context(false, request);
  if (!result.context) return { response: result.response! };
  if (!canViewIntegrationHub(result.context)) return { response: permissionError('FORBIDDEN','Your role cannot view integration settings.',403,request) };
  return { context: result.context };
}

export function requestIdFor(request: Request): string {
  const provided = request.headers.get('x-request-id')?.trim();
  return provided && provided.length <= 128 ? provided : crypto.randomUUID();
}

export function idempotencyKeyFor(request: Request, bodyKey?: unknown): string {
  const value = request.headers.get('idempotency-key')?.trim() || (typeof bodyKey === 'string' ? bodyKey.trim() : '');
  return value && value.length <= 160 ? value : requestIdFor(request);
}

export function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function loadIntegration(context: Phase1Context, integrationId: string) {
  if (!validUuid(integrationId)) return { error: 'not_found' as const };
  const { data, error } = await getSupabaseAdmin().from('company_integrations').select(INTEGRATION_COLUMNS).eq('company_id',context.companyId).eq('id',integrationId).maybeSingle();
  if (error || !data) return { error: 'not_found' as const };
  if (!await canAccessIntegrationScope(context,data.plant_id ?? null,data.production_line_id ?? null)) return { error: 'forbidden' as const };
  return { integration: data };
}

export async function writeHubAudit(context: Phase1Context, action: string, request: Request, integration: { id: string; provider_key: string; plant_id?: string | null; production_line_id?: string | null }, state: Record<string,unknown>, result: 'success'|'failed'='success') {
  const { writeAuditEvent } = await import('@/lib/audit');
  try {
    await writeAuditEvent({ context, action, result, resourceType: 'integration', resourceId: integration.id, plantId: integration.plant_id ?? null, productionLineId: integration.production_line_id ?? null, request, integrationSystem: integration.provider_key, metadata: { integration_state: state } });
  } catch {
    // The database trigger has already written the append-only integration audit record.
  }
}

export function jsonError(message: string, status: number, request: Request, code = 'INTEGRATION_REQUEST_FAILED') {
  return Response.json({ error: { code, message, request_id: requestIdFor(request) } }, { status, headers: { 'x-request-id': requestIdFor(request) } });
}
