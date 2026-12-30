import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canManageIntegration } from '@/lib/integrations/hubAccess';
import { createConnectorAdapter } from '@/lib/integrations/providerRegistry';
import { idempotencyKeyFor,jsonError,loadIntegration,requestIdFor,requireHubContext,writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime='nodejs';
type RouteContext={params:Promise<{integrationId:string}>};

export async function POST(request:Request,route:RouteContext){
  const auth=await requireHubContext(request);
  if(!auth.context)return auth.response!;
  const {integrationId}=await route.params;
  const loaded=await loadIntegration(auth.context,integrationId);
  if(!loaded.integration)return jsonError('Integration not found.',loaded.error==='forbidden'?403:404,request,'INTEGRATION_NOT_FOUND');
  if(!canManageIntegration(auth.context))return jsonError('Your role cannot run a reconciliation.',403,request,'FORBIDDEN');
  let body:any={};try{body=await request.json();}catch{/* Request idempotency is generated if no body is provided. */}
  const requestId=requestIdFor(request),idempotencyKey=idempotencyKeyFor(request,body?.idempotency_key),admin=getSupabaseAdmin();
  const replay=await admin.from('integration_reconciliation_runs').select('*').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('idempotency_key',idempotencyKey).maybeSingle();
  if(replay.error)return jsonError('Unable to check reconciliation history.',503,request);
  if(replay.data)return Response.json({run:replay.data,duplicate:true});
  const adapter=createConnectorAdapter(loaded.integration.provider_key);
  const operation=await adapter.reconcile(requestId);
  const {data:run,error}=await admin.from('integration_reconciliation_runs').insert({company_id:auth.context.companyId,integration_id:integrationId,request_id:requestId,idempotency_key:idempotencyKey,status:'configuration_required',created_by:auth.context.userId,completed_at:new Date().toISOString(),differences:[{category:'connector_not_configured',message:operation.message}]}).select('*').single();
  if(error?.code==='23505'){
    const duplicate=await admin.from('integration_reconciliation_runs').select('*').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('idempotency_key',idempotencyKey).maybeSingle();
    if(duplicate.data)return Response.json({run:duplicate.data,duplicate:true});
  }
  if(error||!run)return jsonError('Unable to record reconciliation.',500,request);
  await writeHubAudit(auth.context,'integration.reconciliation_requested',request,loaded.integration,{reconciliation_id:run.id,status:run.status,live_request_made:false});
  return Response.json({run,message:operation.message,live_request_made:false},{status:202});
}
