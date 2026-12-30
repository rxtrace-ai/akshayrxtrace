import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission } from '@/lib/phase1/auth';
import { canAccessIntegrationScope, canManageIntegration, canManageIntegrationCredentials } from '@/lib/integrations/hubAccess';
import { getProviderDefinition, isHttpsUrl } from '@/lib/integrations/providerRegistry';
import { encryptIntegrationSecret } from '@/lib/integrations/credentialVault';
import { INTEGRATION_COLUMNS, jsonError, requireHubContext, writeHubAudit, idempotencyKeyFor } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.from('company_integrations').select(INTEGRATION_COLUMNS).eq('company_id',auth.context.companyId).order('updated_at',{ascending:false});
  if (error) return jsonError('Unable to load integrations right now.',503,request);
  const integrations = [];
  for (const row of data || []) if (await canAccessIntegrationScope(auth.context,row.plant_id ?? null,row.production_line_id ?? null)) integrations.push(row);
  const ids = integrations.map((row) => row.id);
  let credentialIds = new Set<string>();
  if (ids.length) {
    const { data: credentials, error: credentialError } = await admin.from('integration_credentials').select('integration_id').eq('company_id',auth.context.companyId).in('integration_id',ids);
    if (credentialError) return jsonError('Unable to load integration setup status.',503,request);
    credentialIds = new Set((credentials || []).map((row) => String(row.integration_id)));
  }
  const safeIntegrations = integrations.map((row) => ({ ...row, credential_configured: credentialIds.has(row.id) }));
  let waitingForRetry = 0;
  let apiCallsThisMinute = 0;
  if (ids.length) {
    const minute = new Date(); minute.setSeconds(0,0);
    const [failures,usage] = await Promise.all([
      admin.from('integration_sync_errors').select('id').eq('company_id',auth.context.companyId).in('integration_id',ids).eq('retryable',true).is('resolved_at',null),
      admin.from('integration_rate_limit_windows').select('request_count').eq('company_id',auth.context.companyId).in('integration_id',ids).gte('window_start',minute.toISOString()),
    ]);
    if (failures.error || usage.error) return jsonError('Unable to load integration activity.',503,request);
    waitingForRetry = failures.data?.length || 0;
    apiCallsThisMinute = (usage.data || []).reduce((total:number,row:any)=>total+Number(row.request_count||0),0);
  }
  return NextResponse.json({
    integrations: safeIntegrations,
    summary: {
      active: safeIntegrations.filter((row) => row.status === 'active').length,
      failed: safeIntegrations.filter((row) => row.status === 'error').length,
      pending_configuration: safeIntegrations.filter((row) => row.status === 'configuration_required').length,
      waiting_for_retry: waitingForRetry,
      webhook_enabled: safeIntegrations.filter((row) => row.webhook_enabled).length,
      api_calls_this_minute: apiCallsThisMinute,
      webhook_limit_per_minute: safeIntegrations.filter((row) => row.webhook_enabled).reduce((total,row)=>total+(Number.isInteger(Number(row.rate_limit?.webhook_per_minute))?Math.max(1,Math.min(1000,Number(row.rate_limit.webhook_per_minute))):120),0),
      last_successful_sync_at: safeIntegrations.map((row) => row.last_successful_sync_at).filter(Boolean).sort().at(-1) || null,
    },
    permissions: { can_manage: canManageIntegration(auth.context), can_create: canManageIntegrationCredentials(auth.context), can_manage_credentials: canManageIntegrationCredentials(auth.context), can_export: hasPermission(auth.context,'export.reports') },
  });
}

export async function POST(request: Request) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  if (!canManageIntegrationCredentials(auth.context)) return jsonError('Only a Company Admin can add integrations.',403,request,'FORBIDDEN');
  let body: any;
  try { body = await request.json(); } catch { return jsonError('Enter valid integration details.',400,request,'INVALID_BODY'); }
  const provider = getProviderDefinition(String(body?.provider_key || ''));
  const category = String(body?.category || '').toLowerCase();
  const displayName = String(body?.display_name || provider?.displayName || '').trim().slice(0,120);
  const environment = body?.environment === 'production' ? 'production' : 'sandbox';
  const countryCode = typeof body?.country_code === 'string' && body.country_code.trim() ? body.country_code.trim().toUpperCase() : null;
  const plantId = typeof body?.plant_id === 'string' && body.plant_id ? body.plant_id : null;
  const lineId = typeof body?.production_line_id === 'string' && body.production_line_id ? body.production_line_id : null;
  const endpoint = typeof body?.endpoint_url === 'string' && body.endpoint_url.trim() ? body.endpoint_url.trim() : null;
  const authStrategy = String(body?.auth_strategy || provider?.authStrategies[0] || 'file_exchange');
  const credential = body?.credential;
  if (!provider || !['erp','wms','mes','pos','3pl','regulatory'].includes(category) || !displayName) return jsonError('Choose a supported connector category and provider.',400,request,'INVALID_PROVIDER');
  if(category==='regulatory'&&(!countryCode||!/^[A-Z]{2}$/.test(countryCode)))return jsonError('Enter a two-letter country code for the regulatory integration.',400,request,'INVALID_COUNTRY');
  if (!['generic_rest','generic_soap','csv_file_exchange'].includes(provider.providerKey) && provider.category !== category) return jsonError('That provider is not available in this connector category.',400,request,'INVALID_PROVIDER_CATEGORY');
  if (!provider.authStrategies.includes(authStrategy)) return jsonError('Choose an authentication method supported by this provider.',400,request,'INVALID_AUTH_STRATEGY');
  if (endpoint && !isHttpsUrl(endpoint)) return jsonError('Use a valid HTTPS endpoint.',400,request,'INVALID_ENDPOINT');
  if (lineId && !plantId) return jsonError('Choose a plant before selecting a production line.',400,request,'INVALID_SCOPE');
  if (!await canAccessIntegrationScope(auth.context,plantId,lineId,true)) return jsonError('Choose a plant and production line assigned to your account.',403,request,'FORBIDDEN_SCOPE');
  const hasCredential = typeof credential === 'string' ? Boolean(credential.trim()) : Boolean(credential && typeof credential === 'object' && Object.keys(credential).length);
  if (hasCredential && !canManageIntegrationCredentials(auth.context)) return jsonError('Only a Company Admin can add or rotate connector credentials.',403,request,'CREDENTIALS_FORBIDDEN');
  let encryptedPayload: string | null = null;
  if (hasCredential) {
    const value = typeof credential === 'string' ? credential : JSON.stringify(credential);
    try { encryptedPayload = encryptIntegrationSecret(value); }
    catch { return jsonError('Credential encryption is not available. Ask your administrator to configure the server key.',503,request,'CREDENTIAL_ENCRYPTION_UNAVAILABLE'); }
  }
  const requestKey = idempotencyKeyFor(request,body?.idempotency_key);
  const existing = await getSupabaseAdmin().from('company_integrations').select(INTEGRATION_COLUMNS).eq('company_id',auth.context.companyId).eq('idempotency_key',requestKey).maybeSingle();
  if (existing.data) return NextResponse.json({ integration: existing.data, duplicate: true }, { status: 200 });
  const integrationRow = {
    company_id: auth.context.companyId, provider_key: provider.providerKey, category,
    country_code: countryCode,
    regulatory_scope: body?.regulatory_scope && typeof body.regulatory_scope === 'object' ? body.regulatory_scope : {},
    display_name: displayName, environment, auth_strategy: authStrategy,
    api_version: typeof body?.api_version === 'string' ? body.api_version.slice(0,80) : null,
    endpoint_url: endpoint, capabilities: Array.isArray(body?.capabilities) ? body.capabilities.filter((value: unknown) => provider.capabilities.includes(String(value))) : provider.capabilities,
    sync_direction: ['inbound','outbound','bidirectional'].includes(body?.sync_direction) ? body.sync_direction : 'inbound',
    sync_modes: Array.isArray(body?.sync_modes) ? body.sync_modes.filter((mode: unknown) => ['manual','scheduled','webhook','polling','file_exchange'].includes(String(mode))) : ['manual'],
    webhook_enabled: Boolean(body?.webhook_enabled),
    polling_interval_seconds: Number.isInteger(body?.polling_interval_seconds) ? Math.min(86400,Math.max(60,body.polling_interval_seconds)) : null,
    retry_policy: { max_attempts: 3, backoff_seconds: [60,300,900] }, rate_limit: {},
    adapter_version: provider.adapterVersion, plant_id: plantId, production_line_id: lineId,
    warehouse_code: typeof body?.warehouse_code === 'string' ? body.warehouse_code.trim().slice(0,120) || null : null,
    status: provider.connectionMode === 'file_exchange' ? 'configured' : 'configuration_required',
    idempotency_key: requestKey, created_by: auth.context.userId, updated_by: auth.context.userId,
  };
  const { data: integration, error } = await getSupabaseAdmin().from('company_integrations').insert(integrationRow).select(INTEGRATION_COLUMNS).single();
  if (error?.code === '23505') {
    const replay=await getSupabaseAdmin().from('company_integrations').select(INTEGRATION_COLUMNS).eq('company_id',auth.context.companyId).eq('idempotency_key',requestKey).maybeSingle();
    if(replay.data)return NextResponse.json({integration:replay.data,duplicate:true},{status:200});
  }
  if (error || !integration) return jsonError('Unable to save this integration. Check its settings and try again.',500,request);
  if (encryptedPayload) {
    const { error: credentialError } = await getSupabaseAdmin().from('integration_credentials').insert({ company_id: auth.context.companyId, integration_id: integration.id, auth_strategy: authStrategy, encrypted_payload: encryptedPayload, created_by: auth.context.userId, updated_by: auth.context.userId });
    if (credentialError) return jsonError('Integration was saved, but its encrypted credential could not be stored. Reopen it and rotate the credential.',503,request,'CREDENTIAL_SAVE_FAILED');
  }
  await writeHubAudit(auth.context,'integration.created',request,integration,{ provider_key: provider.providerKey, category, environment, plant_id: plantId, production_line_id: lineId, credential_configured: Boolean(encryptedPayload) });
  return NextResponse.json({ integration: { ...integration, credential_configured: Boolean(encryptedPayload) }, message: provider.connectionMode === 'configuration_only' ? 'Integration added. Connection testing and sync require an approved provider contract and sandbox.' : 'Integration added and ready for file exchange.' }, { status: 201 });
}
