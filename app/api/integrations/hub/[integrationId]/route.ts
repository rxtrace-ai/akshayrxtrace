import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canManageIntegration, canManageIntegrationCredentials, canAccessIntegrationScope } from '@/lib/integrations/hubAccess';
import { getProviderDefinition, isHttpsUrl } from '@/lib/integrations/providerRegistry';
import { encryptIntegrationSecret } from '@/lib/integrations/credentialVault';
import { INTEGRATION_COLUMNS, jsonError, loadIntegration, requireHubContext, writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function GET(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  const admin = getSupabaseAdmin();
  const [credential, mapping, jobs, errors, integrationEvents, phase44Events] = await Promise.all([
    admin.from('integration_credentials').select('integration_id').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).maybeSingle(),
    admin.from('integration_field_mappings').select('version,mapping,sample_preview,created_by,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('version',{ascending:false}).limit(20),
    admin.from('integration_sync_jobs').select('id,status,direction,record_type,records_processed,records_succeeded,records_failed,records_skipped,request_id,created_at,completed_at,duration_ms,error_code').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('created_at',{ascending:false}).limit(20),
    admin.from('integration_sync_errors').select('id,job_id,record_type,rxtrace_identifier,external_identifier,error_category,friendly_message,technical_details,error_code,retryable,resolved_at,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).is('resolved_at',null).order('created_at',{ascending:false}).limit(100),
    admin.from('integration_audit_events').select('id,action,actor_user_id,result,request_id,previous_state,new_state,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('created_at',{ascending:false}).limit(100),
    admin.from('phase44_audit_events').select('id,actor,actor_role,action,status,request_id,created_at').eq('company_id',auth.context.companyId).eq('resource_type','integration').eq('resource_id',integrationId).order('created_at',{ascending:false}).limit(100),
  ]);
  if ([credential,mapping,jobs,errors,integrationEvents,phase44Events].some((result) => result.error)) return jsonError('Unable to load integration details.',503,request);
  const events=[...(integrationEvents.data||[]).map((event:any)=>({...event,source:'configuration'})),...(phase44Events.data||[]).map((event:any)=>({...event,source:'activity',result:event.status}))].sort((a:any,b:any)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,100);
  return NextResponse.json({ integration: { ...loaded.integration, credential_configured: Boolean(credential.data) }, mappings: mapping.data || [], jobs: jobs.data || [], failures: errors.data || [],events });
}

export async function PATCH(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  if (!canManageIntegration(auth.context)) return jsonError('Your role cannot change this integration.',403,request,'FORBIDDEN');
  let body: any;
  try { body = await request.json(); } catch { return jsonError('Enter valid integration settings.',400,request,'INVALID_BODY'); }
  if (body?.credential !== undefined && !canManageIntegrationCredentials(auth.context)) return jsonError('Only a Company Admin can add or rotate connector credentials.',403,request,'CREDENTIALS_FORBIDDEN');
  const current = loaded.integration;
  if(current.status==='disabled'&&!canManageIntegrationCredentials(auth.context))return jsonError('Only a Company Admin can change a disabled integration.',403,request,'FORBIDDEN');
  const plantId = body?.plant_id === undefined ? current.plant_id : (typeof body.plant_id === 'string' && body.plant_id ? body.plant_id : null);
  const lineId = body?.production_line_id === undefined ? current.production_line_id : (typeof body.production_line_id === 'string' && body.production_line_id ? body.production_line_id : null);
  if (lineId && !plantId) return jsonError('Choose a plant before selecting a production line.',400,request,'INVALID_SCOPE');
  if (!await canAccessIntegrationScope(auth.context,plantId,lineId,true)) return jsonError('You do not have access to the selected plant or line.',403,request,'FORBIDDEN_SCOPE');
  const provider = getProviderDefinition(current.provider_key);
  if (body?.auth_strategy !== undefined && !provider?.authStrategies.includes(String(body.auth_strategy))) return jsonError('Choose an authentication method supported by this provider.',400,request,'INVALID_AUTH_STRATEGY');
  let encryptedPayload: string | null = null;
  if (body?.credential !== undefined) {
    const payload = typeof body.credential === 'string' ? body.credential : body.credential && typeof body.credential === 'object' ? JSON.stringify(body.credential) : '';
    if (!payload.trim()) return jsonError('Enter the credential value to rotate it.',400,request,'INVALID_CREDENTIAL');
    try { encryptedPayload = encryptIntegrationSecret(payload); } catch { return jsonError('Credential encryption is not available.',503,request,'CREDENTIAL_ENCRYPTION_UNAVAILABLE'); }
  }
  const patch: Record<string,unknown> = { updated_by: auth.context.userId, updated_at: new Date().toISOString() };
  for (const key of ['display_name','api_version','warehouse_code']) if (typeof body?.[key] === 'string') patch[key] = body[key].trim().slice(0,160) || null;
  if (body?.environment === 'sandbox' || body?.environment === 'production') patch.environment = body.environment;
  if (body?.endpoint_url !== undefined) {
    const endpoint = typeof body.endpoint_url === 'string' && body.endpoint_url.trim() ? body.endpoint_url.trim() : null;
    if (endpoint && !isHttpsUrl(endpoint)) return jsonError('Use a valid HTTPS endpoint.',400,request,'INVALID_ENDPOINT');
    patch.endpoint_url = endpoint;
  }
  if (body?.auth_strategy !== undefined) patch.auth_strategy = body.auth_strategy;
  if (body?.status === 'paused' || body?.status === 'configured') patch.status = body.status;
  if (body?.status === 'disabled') {
    if (!canManageIntegrationCredentials(auth.context)) return jsonError('Only a Company Admin can disable an integration.',403,request,'FORBIDDEN');
    patch.status = 'disabled';
  }
  if (body?.status === 'active') return jsonError('An integration can only be marked active after a verified connection and live sync are available.',409,request,'LIVE_CONNECTOR_UNAVAILABLE');
  patch.plant_id = plantId;
  patch.production_line_id = lineId;
  const { data: integration, error } = await getSupabaseAdmin().from('company_integrations').update(patch).eq('company_id',auth.context.companyId).eq('id',integrationId).select(INTEGRATION_COLUMNS).single();
  if (error || !integration) return jsonError('Unable to save integration settings.',500,request);
  let credentialConfigured: boolean | undefined;
  if (encryptedPayload) {
    const { error: credentialError } = await getSupabaseAdmin().from('integration_credentials').upsert({ company_id: auth.context.companyId, integration_id: integrationId, auth_strategy: integration.auth_strategy, encrypted_payload: encryptedPayload, rotated_at: new Date().toISOString(), updated_by: auth.context.userId, created_by: auth.context.userId, updated_at: new Date().toISOString() },{onConflict:'company_id,integration_id'});
    if (credentialError) return jsonError('Unable to securely rotate this credential.',503,request,'CREDENTIAL_SAVE_FAILED');
    credentialConfigured = true;
  }
  await writeHubAudit(auth.context,'integration.updated',request,integration,{ status: integration.status, environment: integration.environment, plant_id: plantId, production_line_id: lineId, credential_rotated: credentialConfigured === true });
  return NextResponse.json({ integration: { ...integration, ...(credentialConfigured === undefined ? {} : { credential_configured: credentialConfigured }) } });
}
