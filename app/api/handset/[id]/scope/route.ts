import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getCurrentUserRole, phase1Context, permissionError } from '@/lib/phase1/auth';

export async function PUT(req: Request, route: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (getCurrentUserRole(context) !== 'company_admin') return permissionError('FORBIDDEN', 'Only a Company Admin can assign handsets to production lines.', 403, req);
  const { id } = await route.params;
  const body = await req.json().catch(() => null);
  const plantId = body?.plant_id ? String(body.plant_id) : null;
  const lineId = body?.production_line_id ? String(body.production_line_id) : null;
  if ((plantId && !lineId) || (!plantId && lineId)) return NextResponse.json({ error: 'Choose both a plant and a production line, or clear both.' }, { status: 400 });
  const dispatchEnabled = body?.shipment_dispatch_enabled === true;
  if (dispatchEnabled && (!plantId || !lineId)) return NextResponse.json({ error: 'Assign a plant and production line before enabling shipment dispatch.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  if (plantId && lineId) {
    const { data: line, error } = await admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', lineId).eq('is_active', true).maybeSingle();
    if (error) return NextResponse.json({ error: 'Unable to verify production line.' }, { status: 500 });
    if (!line) return NextResponse.json({ error: 'Choose an active production line in the selected plant.' }, { status: 400 });
  }
  const { data, error } = await admin.from('handsets').update({ plant_id: plantId, production_line_id: lineId, shipment_dispatch_enabled: dispatchEnabled })
    .eq('company_id', context.companyId).eq('id', id).select('id,plant_id,production_line_id,shipment_dispatch_enabled').maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to save handset assignment.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Handset not found in this company.' }, { status: 404 });
  await admin.from('handset_logs').insert({ company_id: context.companyId, handset_id: id, event_type: 'handset_scope_updated', metadata: { plant_id: plantId, production_line_id: lineId, shipment_dispatch_enabled: dispatchEnabled }, created_by: context.userId });
  return NextResponse.json({ item: data });
}
