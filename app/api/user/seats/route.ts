import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getSeatEntitlement } from "@/lib/seats/entitlement";
import { phase1Context, hasPermission } from '@/lib/phase1/auth';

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
          .in("status", ["pending", "active"])
      : { data: [], error: null };

  const { data: lineAssignments, error: lineAssignmentsError } = seatIds.length
    ? await admin.from('seat_line_assignments').select('seat_id,production_line_id,plant_id,plant_production_lines(id,name,is_active)').eq('company_id', context.companyId).in('seat_id', seatIds).in('status', ['pending', 'active'])
    : { data: [], error: null };
  if (lineAssignmentsError) return apiJson({ error: lineAssignmentsError.message }, { status: 500 });
  const linesBySeat = new Map<string, Array<{ id: string; name: string | null; plant_id: string }>>();
  for (const assignment of lineAssignments || []) {
    const seatId = String((assignment as any).seat_id), line = (assignment as any).plant_production_lines;
    if (!linesBySeat.has(seatId)) linesBySeat.set(seatId, []);
    linesBySeat.get(seatId)!.push({ id: String((assignment as any).production_line_id), name: line?.name ?? null, plant_id: String((assignment as any).plant_id) });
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

  const plantsBySeat = new Map<
    string,
    Array<{ id: string; name: string | null; status: string | null }>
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
      assigned_plants: assignedPlants,
      assigned_lines: linesBySeat.get(seat.id) || [],
      plant_ids: assignedPlants.map((plant) => plant.id),
      invitation,
    };
  });
  const pendingCount = rows.filter((row) => row.status === "pending").length;
  const remainingInvitable = Math.max(
    0,
    Number(entitlement.allocated || 0) - Number(entitlement.active || 0) - pendingCount
  );

  return apiJson({
    success: true,
    summary: {
      allocated: entitlement.allocated,
      active: entitlement.active,
      pending: pendingCount,
      remaining: remainingInvitable,
      blocked: remainingInvitable <= 0,
      reason: remainingInvitable <= 0 ? "quota_exceeded" : null,
    },
    seats: rows,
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
  const { data, error } = await admin.from('seats').update({ role: role === 'admin' ? 'company_admin' : role === 'viewer' ? 'auditor' : role, updated_at: new Date().toISOString() })
    .eq('company_id', context.companyId).eq('id', id).select('id,role').maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to update seat role.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  return NextResponse.json({ seat: data });
}

