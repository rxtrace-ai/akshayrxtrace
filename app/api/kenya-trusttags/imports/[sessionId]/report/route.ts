import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { reconciliationCsv } from '@/lib/regulatory/epcis';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';

export async function GET(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  if (!access.canDownload) return NextResponse.json({ success: false, error: 'Your role can view import history but cannot download reports.' }, { status: 403 });
  if (!hasPermission(context, 'export.epcis')) return NextResponse.json({ success: false, error: 'Your role cannot download reconciliation reports.' }, { status: 403 });
  const { sessionId } = await params;
  const admin = getSupabaseAdmin();
  const { data: session, error } = await admin.from('regulatory_import_sessions').select('id,company_id,source_export_id,request_id,source_file_name').eq('id', sessionId).eq('company_id', context.companyId).maybeSingle();
  if (error || !session) return NextResponse.json({ success: false, error: 'Import session was not found.' }, { status: 404 });
  const { data: source } = await admin.from('regulatory_export_manifests').select('shipment_id').eq('id', session.source_export_id).eq('company_id', context.companyId).maybeSingle();
  if (source?.shipment_id) {
    const { data: shipment } = await admin.from('shipments').select('plant_id,production_line_id').eq('id', source.shipment_id).eq('company_id', context.companyId).maybeSingle();
    if ((access.requiresPlant && !shipment?.plant_id) || (shipment?.plant_id && !await canUsePlant(context, shipment.plant_id))) return NextResponse.json({ success: false, error: 'You do not have access to this shipment plant.' }, { status: 403 });
    if (access.isLineSupervisor && (!shipment?.plant_id || !shipment?.production_line_id || !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, error: 'You can download reports only for an assigned production line.' }, { status: 403 });
  } else if (access.requiresPlant) return NextResponse.json({ success: false, error: 'This report is not tied to an assigned plant.' }, { status: 403 });
  const { data: rows, error: rowsError } = await admin.from('regulatory_import_rows').select('record_identifier,sku,batch,packaging_level,parent_sscc,outcome,rejection_code,rejection_message,imported_at').eq('company_id', context.companyId).eq('session_id', sessionId).order('row_number');
  if (rowsError) return NextResponse.json({ success: false, error: 'Could not load reconciliation report rows.' }, { status: 500 });
  const report = reconciliationCsv((rows || []).map((row: any) => ({ ...row, source_file: session.source_file_name, request_id: session.request_id })));
  const name = String(session.source_file_name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || sessionId;
  return new Response(report, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="reconciliation-${name}"`, 'Cache-Control': 'private, no-store' } });
}
