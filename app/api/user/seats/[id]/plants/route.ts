import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

export async function PUT(req: Request, route: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot manage seat assignments.' }, { status: 403 });
  const { id: seatId } = await route.params;
  const body = await req.json().catch(() => null);
  const plantIds = Array.isArray(body?.plant_ids) ? [...new Set<string>(body.plant_ids.map((value: unknown) => String(value)))].filter(Boolean) : null;
  if (!plantIds) return NextResponse.json({ error: 'plant_ids must be an array.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: seat, error: seatError } = await admin.from('seats').select('id,user_id,role').eq('company_id', context.companyId).eq('id', seatId).maybeSingle();
  if (seatError) return NextResponse.json({ error: 'Unable to validate seat.' }, { status: 500 });
  if (!seat) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  if (seat.user_id === context.userId) return NextResponse.json({ error: 'You cannot change your own assignments.' }, { status: 403 });
  const actorRole = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const targetRole = normalizeEnterpriseRole(seat.role);
  const { data: actorAssignments, error: actorAssignmentError } = context.seatId
    ? await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('status', 'active')
    : { data: [], error: null };
  if (actorAssignmentError) return NextResponse.json({ error: 'Unable to verify your plant assignments.' }, { status: 500 });
  const actorPlantIds: string[] = [];
  for (const assignment of actorAssignments || []) if (await canUsePlant(context, assignment.plant_id)) actorPlantIds.push(assignment.plant_id);
  if (actorRole === 'plant_manager') {
    if (!['operator', 'line_supervisor'].includes(String(targetRole))) return NextResponse.json({ error: 'Plant Managers can assign plants only to Operators and Line Supervisors.' }, { status: 403 });
    if (plantIds.some((plantId) => !actorPlantIds.includes(plantId))) return NextResponse.json({ error: 'You can assign users only within your assigned plants.' }, { status: 403 });
    const { data: targetAssignments, error } = await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
    if (error) return NextResponse.json({ error: 'Unable to verify current seat assignments.' }, { status: 500 });
    if (!(targetAssignments || []).some((assignment) => actorPlantIds.includes(assignment.plant_id))) return NextResponse.json({ error: 'This user is not assigned to one of your plants.' }, { status: 403 });
  }
  if (plantIds.length) {
    const { data: plants, error } = await admin.from('plants').select('id').eq('company_id', context.companyId).eq('status', 'active').in('id', plantIds);
    if (error) return NextResponse.json({ error: 'Unable to validate plants.' }, { status: 500 });
    if ((plants || []).length !== plantIds.length) return NextResponse.json({ error: 'Every selected plant must be active and belong to this company.' }, { status: 400 });
  }
  const { data: currentLines, error: currentLinesError } = await admin.from('seat_line_assignments').select('id,plant_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (currentLinesError) return NextResponse.json({ error: 'Unable to load current line assignments.' }, { status: 500 });
  const removedLineIds = (currentLines || []).filter((line) => (actorRole !== 'plant_manager' || actorPlantIds.includes(line.plant_id)) && !plantIds.includes(line.plant_id)).map((line) => line.id);
  if (removedLineIds.length) {
    const { error } = await admin.from('seat_line_assignments').update({ status: 'deactivated', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('seat_id', seatId).in('id', removedLineIds);
    if (error) return NextResponse.json({ error: 'Unable to update line assignments.' }, { status: 500 });
  }
  let deactivateQuery = admin.from('seat_plant_assignments').update({ status: 'deactivated', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (actorRole === 'plant_manager') deactivateQuery = deactivateQuery.in('plant_id', actorPlantIds);
  const { error: deactivateError } = await deactivateQuery;
  if (deactivateError) return NextResponse.json({ error: 'Unable to update plant assignments.' }, { status: 500 });
  const { data: existingAssignments, error: existingError } = await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (existingError) return NextResponse.json({ error: 'Unable to load current plant assignments.' }, { status: 500 });
  const existingIds = new Set((existingAssignments || []).map((item) => item.plant_id));
  const addIds = plantIds.filter((plantId) => !existingIds.has(plantId));
  if (addIds.length) {
    const { error } = await admin.from('seat_plant_assignments').insert(addIds.map((plantId: string) => ({ company_id: context.companyId, seat_id: seatId, plant_id: plantId, status: 'active' })));
    if (error) return NextResponse.json({ error: 'Unable to save plant assignments.' }, { status: error.code === '23505' ? 409 : 500 });
  }
  return NextResponse.json({ ok: true, plant_ids: plantIds });
}
