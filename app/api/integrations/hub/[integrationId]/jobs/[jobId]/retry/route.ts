import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canManageIntegration } from '@/lib/integrations/hubAccess';
import { jsonError, loadIntegration, requireHubContext } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string; jobId: string }> };

export async function POST(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId,jobId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  if (!canManageIntegration(auth.context)) return jsonError('Your role cannot retry integration records.',403,request,'FORBIDDEN');
  const { data: job,error } = await getSupabaseAdmin().from('integration_sync_jobs').select('id,status').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('id',jobId).maybeSingle();
  if (error || !job) return jsonError('Sync record not found.',404,request,'JOB_NOT_FOUND');
  const { data: retryable } = await getSupabaseAdmin().from('integration_sync_errors').select('id').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('job_id',jobId).eq('retryable',true).is('resolved_at',null).limit(1);
  if (!retryable?.length) return jsonError('There are no safe failed records to retry.',409,request,'NOT_RETRYABLE');
  return jsonError('This provider has no verified retry adapter configured. Failed records remain unchanged.',409,request,'CONNECTOR_NOT_CONFIGURED');
}
