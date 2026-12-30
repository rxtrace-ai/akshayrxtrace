import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission } from '@/lib/phase1/auth';
import { jsonError,loadIntegration,requireHubContext,writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime='nodejs';
type RouteContext={params:Promise<{integrationId:string}>};
function csvCell(value:unknown){const text=String(value??'');return `"${text.replaceAll('"','""')}"`;}

export async function GET(request:Request,route:RouteContext){
  const auth=await requireHubContext(request);
  if(!auth.context)return auth.response!;
  if(!hasPermission(auth.context,'export.reports'))return jsonError('Your role cannot export integration history.',403,request,'FORBIDDEN');
  const {integrationId}=await route.params;
  const loaded=await loadIntegration(auth.context,integrationId);
  if(!loaded.integration)return jsonError('Integration not found.',loaded.error==='forbidden'?403:404,request,'INTEGRATION_NOT_FOUND');
  const admin=getSupabaseAdmin();
  const [jobs,errors]=await Promise.all([
    admin.from('integration_sync_jobs').select('created_at,direction,record_type,status,records_processed,records_succeeded,records_failed,records_skipped,request_id,duration_ms,error_code').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('created_at',{ascending:false}).limit(1000),
    admin.from('integration_sync_errors').select('created_at,record_type,rxtrace_identifier,external_identifier,error_category,friendly_message,error_code,retryable').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('created_at',{ascending:false}).limit(1000),
  ]);
  if(jobs.error||errors.error)return jsonError('Unable to export integration history.',503,request);
  const header=['kind','time','direction','record_type','status','processed','succeeded','failed','skipped','request_id','duration_ms','error_code','rxtrace_identifier','external_identifier','friendly_message','retryable'];
  const rows=[header,...(jobs.data||[]).map((job:any)=>['sync',job.created_at,job.direction,job.record_type,job.status,job.records_processed,job.records_succeeded,job.records_failed,job.records_skipped,job.request_id,job.duration_ms,job.error_code,'','','','']),...(errors.data||[]).map((error:any)=>['error',error.created_at,'',error.record_type,'failed','','','','','', '',error.error_code,error.rxtrace_identifier,error.external_identifier,error.friendly_message,error.retryable])];
  await writeHubAudit(auth.context,'integration.logs_exported',request,loaded.integration,{job_count:jobs.data?.length||0,error_count:errors.data?.length||0,format:'csv'});
  const csv=rows.map((row)=>row.map(csvCell).join(',')).join('\r\n');
  return new Response(csv,{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="integration-${integrationId.slice(0,8)}-history.csv"`,'cache-control':'no-store'}});
}
