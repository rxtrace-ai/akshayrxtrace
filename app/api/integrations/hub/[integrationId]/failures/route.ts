import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { jsonError, loadIntegration, requireHubContext } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function GET(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  const { data,error } = await getSupabaseAdmin().from('integration_sync_errors').select('id,job_id,record_type,rxtrace_identifier,external_identifier,error_category,friendly_message,technical_details,error_code,retryable,resolved_at,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).is('resolved_at',null).order('created_at',{ascending:false}).limit(200);
  if (error) return jsonError('Unable to load integration errors.',503,request);
  return Response.json({ failures:data || [] });
}
