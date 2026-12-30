import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canAccessGenerationBatch, canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view') && !hasPermission(context, 'print.execute')) return NextResponse.json({ error: 'Your role cannot view print dispositions.' }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const selectedPlantId = params.get('plant_id');
  const selectedLineId = params.get('production_line_id');
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ error: 'You do not have access to this plant.' }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  let query = getSupabaseAdmin().from('label_dispositions').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500);
  if (selectedPlantId) query = query.eq('plant_id', selectedPlantId);
  if (selectedLineId) query = query.eq('production_line_id', selectedLineId);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Unable to load label dispositions' }, { status: 500 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const items = [];
  for (const item of data || []) {
    if (role === 'company_admin') items.push(item);
    else if (item.plant_id && await canUsePlant(context, item.plant_id) && (role !== 'line_supervisor' || Boolean(item.production_line_id)) && (!item.production_line_id || await canUseLine(context, item.plant_id, item.production_line_id))) items.push(item);
  }
  return NextResponse.json({ items });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const disposition = String(body?.disposition || '');
  const serial = String(body?.serial || '').trim();
  const reason = String(body?.reason || '').trim();
  if (!hasPermission(context, 'print.review')) return NextResponse.json({ error: 'This action requires Line Supervisor or Plant Manager access.' }, { status: 403 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const plantId = String(body?.plant_id || ''), lineId = String(body?.production_line_id || '');
  if (!['reprint_requested','rejected','damaged','voided'].includes(disposition) || !serial || !reason || !plantId || !lineId) return NextResponse.json({ error: 'Disposition, serial, reason, plant, and production line are required' }, { status: 400 });
  if (!await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data: label, error: labelError } = await admin.from('labels_units').select('id,generation_batch_id').eq('company_id', context.companyId).eq('serial', serial).maybeSingle();
  if (labelError) return NextResponse.json({ error: 'Unable to verify the selected label.' }, { status: 500 });
  if (!label) return NextResponse.json({ error: 'Unit serial not found in this company' }, { status: 404 });
  if (role !== 'company_admin') {
    const { data: batch, error: batchError } = label.generation_batch_id
      ? await admin.from('code_generation_batches').select('id,company_id,plant_id,production_line_id').eq('company_id', context.companyId).eq('id', label.generation_batch_id).maybeSingle()
      : { data: null, error: null };
    if (batchError) return NextResponse.json({ error: 'Unable to verify the selected label assignment.' }, { status: 500 });
    if (!batch || !await canAccessGenerationBatch(context, batch)) return NextResponse.json({ error: 'You do not have access to this label.' }, { status: 403 });
  }
  const { data, error } = await admin.from('label_dispositions').insert({ company_id: context.companyId, label_unit_id: label.id, generation_batch_id: label.generation_batch_id || null, plant_id: plantId, production_line_id: lineId, disposition, reason: reason.slice(0, 500), actor_id: context.userId }).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to record label disposition' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
