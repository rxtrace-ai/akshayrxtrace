import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canManageIntegration } from '@/lib/integrations/hubAccess';
import { createConnectorAdapter } from '@/lib/integrations/providerRegistry';
import { idempotencyKeyFor, jsonError, loadIntegration, requestIdFor, requireHubContext, writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function POST(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  if (!canManageIntegration(auth.context)) return jsonError('Your role cannot start a sync.',403,request,'FORBIDDEN');
  const integration = loaded.integration;
  if (integration.status === 'paused' || integration.status === 'disabled') return jsonError('Resume this integration before starting a sync.',409,request,'INTEGRATION_PAUSED');
  let body: any = {};
  try { body = await request.json(); } catch { /* Empty request body is valid for a manual sync. */ }
  const requestId = requestIdFor(request);
  const idempotencyKey = idempotencyKeyFor(request,body?.idempotency_key);
  const admin = getSupabaseAdmin();
  const { data: existing, error: findError } = await admin.from('integration_sync_jobs').select('*').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('idempotency_key',idempotencyKey).maybeSingle();
  if (findError) return jsonError('Unable to check sync history.',503,request);
  if (existing) return NextResponse.json({ job:existing,duplicate:true },{status:200});
  const adapter = createConnectorAdapter(integration.provider_key);
  const operation = await adapter.reconcile(requestId);
  const recordType = typeof body?.record_type === 'string' ? body.record_type.slice(0,80) : 'configured_data';
  const row = { company_id:auth.context.companyId,integration_id:integrationId,request_id:requestId,idempotency_key:idempotencyKey,direction:body?.direction === 'outbound' ? 'outbound' : 'inbound',record_type:recordType,status:'configuration_required',error_code:operation.status.toUpperCase(),created_by:auth.context.userId,completed_at:new Date().toISOString() };
  const { data: job, error } = await admin.from('integration_sync_jobs').insert(row).select('*').single();
  if (error || !job) return jsonError('Unable to create the sync record.',500,request);
  const { error: syncError } = await admin.from('integration_sync_errors').insert({ company_id:auth.context.companyId,integration_id:integrationId,job_id:job.id,record_type:recordType,error_category:'connector_not_configured',friendly_message:'This provider is registered, but no verified live connector is configured. Existing file exchange remains available for supported regulatory exports.',technical_details:operation.message,error_code:operation.status,retryable:false });
  if (syncError) return jsonError('Sync was recorded, but its setup message could not be saved.',500,request);
  await writeHubAudit(auth.context,'integration.sync_requested',request,integration,{ job_id:job.id,status:job.status,live_request_made:false });
  return NextResponse.json({ job,message:operation.message,live_request_made:false },{status:202});
}
