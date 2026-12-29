import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

export async function PUT(req: Request, route: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot manage seat assignments.' }, { status: 403 });
  const { id: seatId } = await route.params;
  const body = await req.json().catch(() => null);
  const lineIds = Array.isArray(body?.line_ids) ? [...new Set<string>(body.line_ids.map((value: unknown) => String(value)))].filter(Boolean) : null;
  if (!lineIds) return NextResponse.json({ error: 'line_ids must be an array.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: seat } = await admin.from('seats').select('id,user_id,role').eq('company_id', context.companyId).eq('id', seatId).maybeSingle();
  if (!seat) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  if (seat.user_id === context.userId) return NextResponse.json({ error: 'You cannot change your own assignments.' }, { status: 403 });
  const actorRole = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const targetRole = normalizeEnterpriseRole(seat.role);
  if (actorRole === 'plant_manager' && !['operator', 'line_supervisor'].includes(String(targetRole))) return NextResponse.json({ error: 'Plant Managers can assign lines only to Operators and Line Supervisors.' }, { status: 403 });
  const { data: actorAssignments, error: actorAssignmentError } = context.seatId
    ? await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('status', 'active')
    : { data: [], error: null };
  if (actorAssignmentError) return NextResponse.json({ error: 'Unable to verify your plant assignments.' }, { status: 500 });
  const actorPlantIds: string[] = [];
  for (const assignment of actorAssignments || []) if (await canUsePlant(context, assignment.plant_id)) actorPlantIds.push(assignment.plant_id);
  if (lineIds.length) {
    const { data: lines, error } = await admin.from('plant_production_lines').select('id,plant_id').eq('company_id', context.companyId).eq('is_active', true).in('id', lineIds);
    if (error) return NextResponse.json({ error: 'Unable to validate production lines.' }, { status: 500 });
    if ((lines || []).length !== lineIds.length) return NextResponse.json({ error: 'Every selected line must be active and belong to this company.' }, { status: 400 });
    if (actorRole === 'plant_manager' && (lines || []).some((line) => !actorPlantIds.includes(line.plant_id))) return NextResponse.json({ error: 'You can assign production lines only within your assigned plants.' }, { status: 403 });
    const plantIds = [...new Set((lines || []).map((line) => line.plant_id))];
    const { data: plantAssignments, error: assignmentError } = await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active').in('plant_id', plantIds);
    if (assignmentError) return NextResponse.json({ error: 'Unable to validate plant assignments.' }, { status: 500 });
    if (new Set((plantAssignments || []).map((item) => item.plant_id)).size !== plantIds.length) return NextResponse.json({ error: 'Assign each plant to the seat before assigning its production lines.' }, { status: 400 });
  }
  let deactivateQuery = admin.from('seat_line_assignments').update({ status: 'deactivated', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (actorRole === 'plant_manager') deactivateQuery = deactivateQuery.in('plant_id', actorPlantIds);
  const { error: deactivateError } = await deactivateQuery;
  if (deactivateError) return NextResponse.json({ error: 'Unable to update existing line assignments.' }, { status: 500 });
  if (lineIds.length) {
    const { data: lines, error: lineError } = await admin.from('plant_production_lines').select('id,plant_id').eq('company_id', context.companyId).in('id', lineIds);
    if (lineError || !lines) return NextResponse.json({ error: 'Unable to load selected production lines.' }, { status: 500 });
    const { data: existing, error: existingError } = await admin.from('seat_line_assignments').select('production_line_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
    if (existingError) return NextResponse.json({ error: 'Unable to load current production-line assignments.' }, { status: 500 });
    const existingIds = new Set((existing || []).map((item) => item.production_line_id));
    const newLines = lines.filter((line: any) => !existingIds.has(line.id));
    const { error } = newLines.length ? await admin.from('seat_line_assignments').insert(newLines.map((line: any) => ({ company_id: context.companyId, seat_id: seatId, plant_id: line.plant_id, production_line_id: line.id, status: 'active' }))) : { error: null };
    if (error) return NextResponse.json({ error: 'Unable to save production-line assignments.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, line_ids: lineIds });
}
