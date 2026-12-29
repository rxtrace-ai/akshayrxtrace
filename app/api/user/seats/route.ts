import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getSeatEntitlement } from "@/lib/seats/entitlement";
import { canUseLine, canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

type SeatRow = {
  id: string;
  email: string | null;
  role: string | null;
  status: string | null;
  active: boolean | null;
  invited_at: string | null;
  activated_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  user_id: string | null;
};

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot view seat assignments.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data: companyPlants, error: plantListError } = await admin.from('plants').select('id').eq('company_id', context.companyId).eq('status', 'active');
  if (plantListError) return apiJson({ error: 'Unable to load plant assignments.' }, { status: 500 });
  const visiblePlantIds = new Set<string>();
  for (const plant of companyPlants || []) if (await canUsePlant(context, plant.id)) visiblePlantIds.add(plant.id);
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const entitlement = await getSeatEntitlement(admin, context.companyId);

  const { data: seats, error: seatsError } = await admin
    .from("seats")
    .select(`
      id,
      user_id,
      email,
      role,
      status,
      active,
      invited_at,
      activated_at,
      created_at,
      updated_at
    `)
    .eq("company_id", context.companyId)
    .order("created_at", { ascending: false });

  if (seatsError) {
    return apiJson({ error: seatsError.message }, { status: 500 });
  }

  const seatIds = (seats || []).map((seat) => seat.id);
  const userIds = Array.from(
    new Set(
      (seats || [])
        .map((seat: any) => seat.user_id)
        .filter((value: unknown): value is string => typeof value === "string" && value.length > 0)
    )
  );

  const { data: assignments, error: assignmentsError } =
    seatIds.length > 0
      ? await admin
          .from("seat_plant_assignments")
          .select("seat_id, plant_id, status, plants(id, name, status)")
          .eq("company_id", context.companyId)
          .in("seat_id", seatIds)
          .in("status", ["pending", "active", "deactivated"])
      : { data: [], error: null };

  const { data: lineAssignments, error: lineAssignmentsError } = seatIds.length
    ? await admin.from('seat_line_assignments').select('seat_id,production_line_id,plant_id,status,plant_production_lines(id,name,is_active)').eq('company_id', context.companyId).in('seat_id', seatIds).in('status', ['pending', 'active', 'deactivated'])
    : { data: [], error: null };
  if (lineAssignmentsError) return apiJson({ error: lineAssignmentsError.message }, { status: 500 });
  const linesBySeat = new Map<string, Array<{ id: string; name: string | null; plant_id: string; is_active: boolean; assignment_status: string }>>();
  for (const assignment of lineAssignments || []) {
    const seatId = String((assignment as any).seat_id), line = (assignment as any).plant_production_lines;
    if (!linesBySeat.has(seatId)) linesBySeat.set(seatId, []);
    linesBySeat.get(seatId)!.push({ id: String((assignment as any).production_line_id), name: line?.name ?? null, plant_id: String((assignment as any).plant_id), is_active: Boolean(line?.is_active), assignment_status: String((assignment as any).status) });
  }

  if (assignmentsError) {
    return apiJson({ error: assignmentsError.message }, { status: 500 });
  }

  const { data: invitations, error: invitesError } =
    seatIds.length > 0
      ? await admin
          .from("seat_invitations")
          .select("id, seat_id, status, expires_at, consumed_at, created_at")
          .eq("company_id", context.companyId)
          .in("seat_id", seatIds)
          .order("created_at", { ascending: false })
      : { data: [], error: null };

  if (invitesError) {
    return apiJson({ error: invitesError.message }, { status: 500 });
  }

  const { data: profiles, error: profilesError } =
    userIds.length > 0
      ? await admin
          .from("user_profiles")
          .select("user_id, full_name")
          .in("user_id", userIds)
      : { data: [], error: null };

  if (profilesError) {
    return apiJson({ error: profilesError.message }, { status: 500 });
  }
  const fullNameByUserId = new Map<string, string | null>();
  for (const profile of profiles || []) {
    const userId = (profile as any).user_id ? String((profile as any).user_id) : null;
    const name = (profile as any).full_name ?? null;
    if (userId) fullNameByUserId.set(userId, name);
  }

  const lastActivityByUserId = new Map<string, string>();
  if (userIds.length) {
    const { data: activity, error: activityError } = await admin.from('audit_logs').select('actor,created_at')
      .eq('company_id', context.companyId).in('actor', userIds).order('created_at', { ascending: false }).limit(Math.min(5000, userIds.length * 50));
    if (activityError && activityError.code !== '42P01') return apiJson({ error: 'Unable to load recent seat activity.' }, { status: 500 });
    for (const item of activity || []) if (!lastActivityByUserId.has(String(item.actor))) lastActivityByUserId.set(String(item.actor), String(item.created_at));
  }

  const plantsBySeat = new Map<
    string,
    Array<{ id: string; name: string | null; status: string | null; assignment_status: string }>
  >();
  for (const assignment of assignments || []) {
    const seatId = String((assignment as any).seat_id);
    const plant = (assignment as any).plants;
    if (!plantsBySeat.has(seatId)) {
      plantsBySeat.set(seatId, []);
    }
    plantsBySeat.get(seatId)!.push({
      id: String((assignment as any).plant_id),
      name: plant?.name ?? null,
      status: plant?.status ?? null,
      assignment_status: String((assignment as any).status),
    });
  }

  const latestInviteBySeat = new Map<
    string,
    { id: string; status: string; expires_at: string | null; consumed_at: string | null }
  >();
  for (const invite of invitations || []) {
    const seatId = String((invite as any).seat_id);
    if (!latestInviteBySeat.has(seatId)) {
      latestInviteBySeat.set(seatId, {
        id: String((invite as any).id),
        status: String((invite as any).status || "pending"),
        expires_at: (invite as any).expires_at ?? null,
        consumed_at: (invite as any).consumed_at ?? null,
      });
    }
  }

  const rows = (seats || []).map((seatRaw) => {
    const seat = seatRaw as SeatRow;
    const assignedPlants = plantsBySeat.get(seat.id) || [];
    const invitation = latestInviteBySeat.get(seat.id) || null;

    const full_name = seat.user_id ? fullNameByUserId.get(seat.user_id) ?? null : null;
    return {
      id: seat.id,
      user_id: seat.user_id,
      email: seat.email,
      full_name,
      role: seat.role,
      status: seat.status,
      active: seat.active,
      invited_at: seat.invited_at,
      activated_at: seat.activated_at,
      created_at: seat.created_at,
      updated_at: seat.updated_at,
      assigned_plants: assignedPlants.filter((plant) => role === 'company_admin' || visiblePlantIds.has(plant.id)),
      assigned_lines: (linesBySeat.get(seat.id) || []).filter((line) => role === 'company_admin' || visiblePlantIds.has(line.plant_id)),
      plant_ids: assignedPlants.filter((plant) => role === 'company_admin' || visiblePlantIds.has(plant.id)).map((plant) => plant.id),
      invitation,
      last_activity: seat.user_id ? lastActivityByUserId.get(seat.user_id) || null : null,
    };
  });
  const visibleRows = role === 'company_admin' ? rows : rows.filter((row) => row.assigned_plants.length > 0);
  const pendingCount = visibleRows.filter((row) => row.status === "pending").length;
  const remainingInvitable = Math.max(
    0,
    Number(entitlement.allocated || 0) - Number(entitlement.active || 0) - pendingCount
  );

  return apiJson({
    success: true,
    current_role: role,
    actor_user_id: context.userId,
    summary: {
      allocated: entitlement.allocated,
      active: entitlement.active,
      pending: pendingCount,
      remaining: remainingInvitable,
      blocked: remainingInvitable <= 0,
      reason: remainingInvitable <= 0 ? "quota_exceeded" : null,
    },
    seats: visibleRows,
  });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot manage seats.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const id = String(body?.id || '');
  const role = String(body?.role || '').toLowerCase();
  if (!id || !['company_admin', 'plant_manager', 'line_supervisor', 'operator', 'auditor', 'admin', 'viewer'].includes(role)) {
    return NextResponse.json({ error: 'Choose a valid seat and role.' }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  const { data: target, error: targetError } = await admin.from('seats').select('id,user_id,role,status').eq('company_id', context.companyId).eq('id', id).maybeSingle();
  if (targetError) return NextResponse.json({ error: 'Unable to validate seat.' }, { status: 500 });
  if (!target) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  if (target.user_id === context.userId) return NextResponse.json({ error: 'You cannot change your own role.' }, { status: 403 });
  const actorRole = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (actorRole === 'plant_manager') {
    const canonicalRole = role === 'admin' ? 'company_admin' : role === 'viewer' ? 'viewer' : role;
    if (!['operator', 'line_supervisor'].includes(canonicalRole)) return NextResponse.json({ error: 'Plant Managers can assign Operator or Line Supervisor roles in their assigned plants.' }, { status: 403 });
    const { data: assignments, error: assignmentError } = await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', id).in('status', ['active', 'pending']);
    if (assignmentError) return NextResponse.json({ error: 'Unable to verify seat plant access.' }, { status: 500 });
    if (!assignments?.length) return NextResponse.json({ error: 'This user is not assigned to one of your plants.' }, { status: 403 });
    for (const assignment of assignments) if (!await canUsePlant(context, assignment.plant_id)) return NextResponse.json({ error: 'The user has assignments outside your plants. Ask a Company Admin to change this role.' }, { status: 403 });
    if (canonicalRole === 'line_supervisor') {
      const { data: lines, error: linesError } = await admin.from('seat_line_assignments').select('production_line_id,plant_id,plant_production_lines!inner(is_active)').eq('company_id', context.companyId).eq('seat_id', id).in('status', ['active', 'pending']).eq('plant_production_lines.is_active', true);
      if (linesError) return NextResponse.json({ error: 'Unable to verify production-line access.' }, { status: 500 });
      if (!lines?.length) return NextResponse.json({ error: 'Assign this user to a production line before choosing Line Supervisor.' }, { status: 400 });
      for (const assignment of lines) if (!assignments.some((plant) => plant.plant_id === assignment.plant_id) || !await canUsePlant(context, assignment.plant_id)) return NextResponse.json({ error: 'Line Supervisor assignments must stay within your assigned plants.' }, { status: 403 });
    }
  }
  if (role === 'company_admin' || role === 'admin') {
    if (actorRole !== 'company_admin') return NextResponse.json({ error: 'Only a Company Admin can assign Company Admin access.' }, { status: 403 });
  }
  const { data, error } = await admin.from('seats').update({ role: role === 'admin' ? 'company_admin' : role, updated_at: new Date().toISOString() })
    .eq('company_id', context.companyId).eq('id', id).select('id,role').maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to update seat role.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  return NextResponse.json({ seat: data });
}

