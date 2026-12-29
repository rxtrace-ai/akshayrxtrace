import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';

export async function GET(req: Request, { params }: { params: Promise<{ exportId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  if (!access.canDownload) return NextResponse.json({ success: false, error: 'Your role can view exchange history but cannot download files.' }, { status: 403 });
  if (!hasPermission(context, 'export.epcis')) return NextResponse.json({ success: false, error: 'Your role cannot download regulatory exports.' }, { status: 403 });
  const { exportId } = await params;
  const admin = getSupabaseAdmin();
  const { data: manifest, error: manifestError } = await admin.from('regulatory_export_manifests')
    .select('id,company_id,file_name,status,shipment_id')
    .eq('id', exportId).eq('company_id', context.companyId).maybeSingle();
  if (manifestError || !manifest) return NextResponse.json({ success: false, error: 'Export file was not found.' }, { status: 404 });
  if (manifest.shipment_id) {
    const { data: shipment } = await admin.from('shipments').select('id,plant_id,production_line_id').eq('id', manifest.shipment_id).eq('company_id', context.companyId).maybeSingle();
    if ((access.requiresPlant && !shipment?.plant_id) || (shipment?.plant_id && !await canUsePlant(context, shipment.plant_id))) return NextResponse.json({ success: false, error: 'You do not have access to this shipment plant.' }, { status: 403 });
    if (access.isLineSupervisor && (!shipment?.plant_id || !shipment?.production_line_id || !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, error: 'You can download only exports from an assigned production line.' }, { status: 403 });
  } else if (access.requiresPlant) {
    return NextResponse.json({ success: false, error: 'This export is not tied to an assigned plant.' }, { status: 403 });
  }
  const { data: file, error: fileError } = await admin.from('regulatory_export_files').select('content_type,file_content').eq('company_id', context.companyId).eq('manifest_id', exportId).maybeSingle();
  if (fileError || !file) return NextResponse.json({ success: false, error: 'Export file contents are unavailable.' }, { status: 404 });
  const { error: recordError } = await admin.rpc('record_regulatory_export_download_atomic', { p_company_id: context.companyId, p_manifest_id: exportId, p_actor_id: context.userId });
  if (recordError) return NextResponse.json({ success: false, error: recordError.message.includes('EXPORT_NOT_FOUND') ? 'Export file was not found.' : 'Could not record this download.' }, { status: recordError.message.includes('EXPORT_NOT_FOUND') ? 404 : 500 });
  const fileName = String(manifest.file_name).replace(/[\r\n"\\]/g, '_');
  return new Response(file.file_content, { status: 200, headers: {
    'Content-Type': file.content_type,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'private, no-store',
  } });
}
