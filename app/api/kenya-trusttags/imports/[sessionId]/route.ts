import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';

async function scopedSession(sessionId: string, context: NonNullable<Awaited<ReturnType<typeof phase1Context>>['context']>) {
  const admin = getSupabaseAdmin();
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  const { data: session, error } = await admin.from('regulatory_import_sessions').select('*').eq('id', sessionId).eq('company_id', context.companyId).maybeSingle();
  if (error || !session) return { response: NextResponse.json({ success: false, error: 'Import session was not found.' }, { status: 404 }) };
  const { data: source } = await admin.from('regulatory_export_manifests').select('id,shipment_id').eq('id', session.source_export_id).eq('company_id', context.companyId).maybeSingle();
  if (source?.shipment_id) {
    const { data: shipment } = await admin.from('shipments').select('plant_id,production_line_id').eq('id', source.shipment_id).eq('company_id', context.companyId).maybeSingle();
    if ((access.requiresPlant && !shipment?.plant_id) || (shipment?.plant_id && !await canUsePlant(context, shipment.plant_id))) return { response: NextResponse.json({ success: false, error: 'You do not have access to this shipment plant.' }, { status: 403 }) };
    if (access.isLineSupervisor && (!shipment?.plant_id || !shipment?.production_line_id || !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return { response: NextResponse.json({ success: false, error: 'You can view only imports for an assigned production line.' }, { status: 403 }) };
  } else if (access.requiresPlant) return { response: NextResponse.json({ success: false, error: 'This import is not tied to an assigned plant.' }, { status: 403 }) };
  return { admin, session, source };
}

export async function GET(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'export.epcis')) return NextResponse.json({ success: false, error: 'Your role cannot view exchange history.' }, { status: 403 });
  const { sessionId } = await params;
  const scoped = await scopedSession(sessionId, context);
  if ('response' in scoped) return scoped.response;
  const url = new URL(req.url);
  const page = Math.max(1, Math.min(100_000, Number(url.searchParams.get('page')) || 1));
  const pageSize = Math.max(1, Math.min(500, Number(url.searchParams.get('page_size')) || 100));
  const from = (page - 1) * pageSize;
  const { data: rows, error, count } = await scoped.admin.from('regulatory_import_rows').select('id,row_number,record_identifier,sku,batch,packaging_level,parent_sscc,outcome,rejection_code,rejection_message,source_row,imported_at,created_at', { count: 'exact' }).eq('company_id', context.companyId).eq('session_id', sessionId).order('row_number').range(from, from + pageSize - 1);
  if (error) return NextResponse.json({ success: false, error: 'Could not load reconciliation rows.' }, { status: 500 });
  return NextResponse.json({ success: true, session: scoped.session, sourceExport: scoped.source, rows: rows || [], page, pageSize, totalRows: count || 0 });
}

export async function POST(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!regulatoryExchangeAccess(context.seatRole, context.isOwner).canImport) return NextResponse.json({ success: false, error: 'Your role cannot commit response imports.' }, { status: 403 });
  const { sessionId } = await params;
  const body = await req.json().catch(() => null);
  if (body?.confirm !== true) return NextResponse.json({ success: false, error: 'Confirm the reconciliation results before committing.' }, { status: 400 });
  const scoped = await scopedSession(sessionId, context);
  if ('response' in scoped) return scoped.response;
  const { data, error } = await scoped.admin.rpc('commit_regulatory_import_atomic', { p_company_id: context.companyId, p_session_id: sessionId, p_actor_id: context.userId });
  if (error) {
    const missing = error.message.includes('IMPORT_NOT_FOUND');
    return NextResponse.json({ success: false, error: missing ? 'Import session was not found.' : 'Could not commit reconciliation results.' }, { status: missing ? 404 : 500 });
  }
  const result = Array.isArray(data) ? data[0] : data;
  return NextResponse.json({ success: true, duplicate: Boolean(result?.duplicate), session: result?.session });
}
