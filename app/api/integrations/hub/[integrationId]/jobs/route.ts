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
  const { data,error } = await getSupabaseAdmin().from('integration_sync_jobs').select('id,request_id,direction,record_type,status,records_processed,records_succeeded,records_failed,records_skipped,started_at,completed_at,duration_ms,error_code,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('created_at',{ascending:false}).limit(100);
  if (error) return jsonError('Unable to load sync history.',503,request);
  return Response.json({ jobs:data || [] });
}
