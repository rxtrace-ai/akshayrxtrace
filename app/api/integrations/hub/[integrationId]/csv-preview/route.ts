import Papa from 'papaparse';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { previewMappedRecords, validateFieldMapping } from '@/lib/integrations/fieldMapping';
import { jsonError, loadIntegration, requireHubContext, writeHubAudit } from '@/lib/integrations/hubServer';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

export async function POST(request: Request, route: RouteContext) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { integrationId } = await route.params;
  const loaded = await loadIntegration(auth.context,integrationId);
  if (!loaded.integration) return jsonError('Integration not found.',loaded.error === 'forbidden' ? 403 : 404,request,'INTEGRATION_NOT_FOUND');
  let body: any;
  try { body = await request.json(); } catch { return jsonError('Upload a CSV file to preview its mapping.',400,request,'INVALID_BODY'); }
  if (typeof body?.csv_content !== 'string' || body.csv_content.length > 2_000_000) return jsonError('Choose a CSV file smaller than 2 MB.',413,request,'CSV_TOO_LARGE');
  const parsed = Papa.parse<Record<string,string>>(body.csv_content,{ header:true,skipEmptyLines:true,dynamicTyping:false });
  if (parsed.errors.length) return Response.json({ error:{code:'CSV_INVALID',message:'Review the CSV headers and row formatting.',request_id:crypto.randomUUID()},details:parsed.errors.slice(0,20).map((item)=>({row:(item.row ?? 0)+1,message:item.message})) },{status:400});
  const { data: mappingRow,error } = await getSupabaseAdmin().from('integration_field_mappings').select('version,mapping').eq('company_id',auth.context.companyId).eq('integration_id',integrationId).order('version',{ascending:false}).limit(1).maybeSingle();
  if (error) return jsonError('Unable to load the saved field mapping.',503,request);
  const mappingValue = mappingRow?.mapping || body?.mapping;
  if (!mappingValue || typeof mappingValue !== 'object') return jsonError('Save a field mapping before previewing this CSV.',409,request,'MAPPING_REQUIRED');
  const checked=validateFieldMapping(mappingValue);
  if(!checked.ok)return jsonError('The saved field mapping needs attention before this CSV can be checked.',409,request,'INVALID_MAPPING');
  const preview = previewMappedRecords(checked.mapping,parsed.data.slice(0,10_000));
  await writeHubAudit(auth.context,'integration.csv_previewed',request,loaded.integration,{ record_count:parsed.data.length,valid_count:preview.validCount,failed_count:preview.failedCount,mapping_version:mappingRow?.version ?? null });
  return Response.json({ preview:{...preview,rows:preview.rows.slice(0,20)},total_rows:parsed.data.length,preview_rows:Math.min(parsed.data.length,20),mapping_version:mappingRow?.version ?? null,imported:false,message:'This is a validation preview only. Import data with the existing ERP CSV workflow after reviewing the mapped rows.' });
}
