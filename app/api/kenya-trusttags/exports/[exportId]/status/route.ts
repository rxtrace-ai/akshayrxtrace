import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, phase1Context } from '@/lib/phase1/auth';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';

export async function PATCH(req: Request, { params }: { params: Promise<{ exportId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  if (!access.canCreate) return NextResponse.json({ success: false, error: 'Your role cannot update export status.' }, { status: 403 });
  const { exportId } = await params;
  const body = await req.json().catch(() => null);
  const status = String(body?.status || '');
  if (!['uploaded_externally','response_pending'].includes(status)) return NextResponse.json({ success: false, error: 'Select Uploaded externally or Response pending.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: manifest, error: manifestError } = await admin.from('regulatory_export_manifests').select('id,shipment_id').eq('id', exportId).eq('company_id', context.companyId).maybeSingle();
  if (manifestError || !manifest) return NextResponse.json({ success: false, error: 'Export was not found.' }, { status: 404 });
  if (manifest.shipment_id) {
    const { data: shipment } = await admin.from('shipments').select('plant_id,production_line_id').eq('id', manifest.shipment_id).eq('company_id', context.companyId).maybeSingle();
    if ((access.requiresPlant && !shipment?.plant_id) || (shipment?.plant_id && !await canUsePlant(context, shipment.plant_id))) return NextResponse.json({ success: false, error: 'You do not have access to this shipment plant.' }, { status: 403 });
    if (access.isLineSupervisor && (!shipment?.plant_id || !shipment?.production_line_id || !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, error: 'You can update only exports from an assigned production line.' }, { status: 403 });
  } else if (access.requiresPlant) return NextResponse.json({ success: false, error: 'This export is not tied to an assigned plant.' }, { status: 403 });
  const { data, error } = await admin.rpc('transition_regulatory_export_status_atomic', { p_company_id: context.companyId, p_manifest_id: exportId, p_actor_id: context.userId, p_next_status: status, p_metadata: { source: 'manual_file_exchange' } });
  if (error) return NextResponse.json({ success: false, error: error.message.includes('INVALID_EXPORT_TRANSITION') ? 'This export cannot move to that status.' : 'Could not update export status.' }, { status: error.message.includes('EXPORT_NOT_FOUND') ? 404 : 409 });
  const result = Array.isArray(data) ? data[0] : data;
  return NextResponse.json({ success: true, manifest: result?.manifest });
}
