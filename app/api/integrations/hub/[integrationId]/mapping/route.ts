import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canManageIntegration } from '@/lib/integrations/hubAccess';
import { validateFieldMapping, previewMappedRecords } from '@/lib/integrations/fieldMapping';
import { idempotencyKeyFor, jsonError, loadIntegration, requireHubContext, writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function GET(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  const { data, error } = await getSupabaseAdmin().from('integration_field_mappings').select('version,mapping,sample_preview,created_by,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('version',{ascending:false}).limit(50);
  if (error) return jsonError('Unable to load field mapping history.',503,request);
  return NextResponse.json({ mappings: data || [] });
}

export async function POST(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  if (!canManageIntegration(auth.context)) return jsonError('Your role cannot change field mappings.',403,request,'FORBIDDEN');
  let body: any;
  try { body = await request.json(); } catch { return jsonError('Enter a valid mapping.',400,request,'INVALID_BODY'); }
  const checked = validateFieldMapping(body?.mapping);
  if (!checked.ok) return NextResponse.json({ error: { code: 'INVALID_MAPPING', message: 'Review the highlighted field mappings.', request_id: crypto.randomUUID() }, details: checked.errors },{status:400});
  const sample = Array.isArray(body?.sample_records) ? body.sample_records.filter((row: unknown) => row && typeof row === 'object' && !Array.isArray(row)).slice(0,20) : [];
  const preview = previewMappedRecords(checked.mapping,sample);
  const admin = getSupabaseAdmin();
  const idempotencyKey=idempotencyKeyFor(request,body?.idempotency_key);
  const replay=await admin.from('integration_field_mappings').select('version,mapping,sample_preview,created_by,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('idempotency_key',idempotencyKey).maybeSingle();
  if(replay.data)return NextResponse.json({mapping:replay.data,preview:replay.data.sample_preview,duplicate:true},{status:200});
  const { data: latest, error: latestError } = await admin.from('integration_field_mappings').select('version').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('version',{ascending:false}).limit(1).maybeSingle();
  if (latestError) return jsonError('Unable to save the mapping version.',503,request);
  const version = Number(latest?.version || 0) + 1;
  const { data, error } = await admin.from('integration_field_mappings').insert({ company_id:auth.context.companyId,integration_id:integrationId,version,idempotency_key:idempotencyKey,mapping:checked.mapping,sample_preview:preview,created_by:auth.context.userId }).select('version,mapping,sample_preview,created_by,created_at').single();
  if(error?.code==='23505'){
    const duplicate=await admin.from('integration_field_mappings').select('version,mapping,sample_preview,created_by,created_at').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).eq('idempotency_key',idempotencyKey).maybeSingle();
    if(duplicate.data)return NextResponse.json({mapping:duplicate.data,preview:duplicate.data.sample_preview,duplicate:true},{status:200});
  }
  if (error || !data) return jsonError('Unable to save field mapping.',500,request);
  await writeHubAudit(auth.context,'integration.mapping_saved',request,loaded.integration,{ mapping_version: version, field_count: Object.keys(checked.mapping).length, valid_sample_rows: preview.validCount, failed_sample_rows: preview.failedCount });
  return NextResponse.json({ mapping: data, preview },{status:201});
}
