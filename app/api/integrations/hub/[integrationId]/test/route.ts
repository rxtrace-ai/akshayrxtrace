import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { createConnectorAdapter } from '@/lib/integrations/providerRegistry';
import { canManageIntegration } from '@/lib/integrations/hubAccess';
import { jsonError, loadIntegration, requireHubContext, writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function POST(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  if (!canManageIntegration(auth.context)) return jsonError('Your role cannot test this integration.',403,request,'FORBIDDEN');
  const integration = loaded.integration;
  const { data: credentials, error } = await getSupabaseAdmin().from('integration_credentials').select('id').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).maybeSingle();
  if (error) return jsonError('Unable to check saved authentication settings.',503,request);
  const adapter = createConnectorAdapter(integration.provider_key);
  const result = await adapter.testConnection({ providerKey:integration.provider_key,environment:integration.environment,endpointUrl:integration.endpoint_url,authStrategy:integration.auth_strategy,credentialConfigured:Boolean(credentials),enabled:integration.status !== 'disabled' });
  const nextStatus = result.status === 'configuration_required' ? 'configuration_required' : result.status === 'configured' ? 'configured' : 'error';
  const { error: updateError } = await getSupabaseAdmin().from('company_integrations').update({ last_connection_status:result.status,last_connection_checked_at:result.checkedAt,status:integration.status === 'paused' || integration.status === 'disabled' ? integration.status : nextStatus,updated_by:auth.context.userId,updated_at:result.checkedAt }).eq('company_id',auth.context.companyId).eq('id',integrationId);
  if (updateError) return jsonError('Connection settings were checked but the result could not be saved.',503,request);
  await writeHubAudit(auth.context,'integration.connection_tested',request,integration,{ connection_status:result.status,live_request_made:false });
  return NextResponse.json({ result });
}
