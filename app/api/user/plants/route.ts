import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getPlantEntitlement } from "@/lib/plants/entitlement";
import { canUsePlant, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';

const PLANT_FIELDS =
  "id, company_id, name, plant_code, street_address, city_state, timezone, contact_email, location_description, status, activated_at, created_at, updated_at";

const optionalText = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  return normalized || null;
};

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'plants.manage')) return apiJson({ error: 'Your role cannot view plant management.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("plants")
    .select(`${PLANT_FIELDS}`)
    .eq("company_id", context.companyId)
    .order("created_at", { ascending: false });

  if (error) {
    return apiJson({ error: 'Unable to load plants right now.' }, { status: 500 });
  }

  const role = getCurrentUserRole(context);
  let managerPlantIds = new Set<string>();
  if (role === 'plant_manager' && context.seatId) {
    const { data: assignments, error: assignmentError } = await admin.from('seat_plant_assignments').select('plant_id')
      .eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('status', 'active');
    if (assignmentError) return apiJson({ error: 'Unable to load your plant assignments.' }, { status: 500 });
    managerPlantIds = new Set((assignments || []).map((row) => String(row.plant_id)));
  }
  const visibleRows = (data || []).filter((plant) => role === 'company_admin' || (role === 'plant_manager' && managerPlantIds.has(plant.id)));
  const plantIds = visibleRows.map((plant) => plant.id);
  const [lineResult, assignmentResult] = plantIds.length ? await Promise.all([
    admin.from('plant_production_lines').select('plant_id').eq('company_id', context.companyId).in('plant_id', plantIds),
    admin.from('seat_plant_assignments').select('plant_id,seat_id').eq('company_id', context.companyId).eq('status', 'active').in('plant_id', plantIds),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (lineResult.error || assignmentResult.error) return apiJson({ error: 'Unable to load plant summaries.' }, { status: 500 });
  const lineCounts = new Map<string, number>();
  const userCounts = new Map<string, Set<string>>();
  for (const line of lineResult.data || []) lineCounts.set(line.plant_id, (lineCounts.get(line.plant_id) || 0) + 1);
  for (const assignment of assignmentResult.data || []) {
    const users = userCounts.get(assignment.plant_id) || new Set<string>();
    users.add(assignment.seat_id);
    userCounts.set(assignment.plant_id, users);
  }
  const rows = visibleRows.map((plant) => ({ ...plant, production_line_count: lineCounts.get(plant.id) || 0, assigned_user_count: userCounts.get(plant.id)?.size || 0 }));
  const entitlement = await getPlantEntitlement(admin, context.companyId);

  return apiJson({
    success: true,
    summary: {
      allocated: entitlement.allocated,
      active: entitlement.active,
      remaining: entitlement.remaining,
      blocked: entitlement.blocked,
      reason: entitlement.reason,
    },
    plants: rows,
  });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'plants.manage')) return apiJson({ error: 'Only a Company Admin or assigned Plant Manager can manage plants.' }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").trim();
  const street_address = String(body.street_address || "").trim();
  const city_state = String(body.city_state || "").trim();
  const location_description = String(body.location_description || "").trim();
  const plant_code = optionalText(body.plant_code);
  const timezone = optionalText(body.timezone);
  const contact_email = optionalText(body.contact_email);

  if (!name || !street_address || !city_state) {
    return apiJson({ error: "Missing required fields" }, { status: 400 });
  }

  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("activate_plant_atomic", {
    p_company_id: context.companyId,
    p_actor_user_id: context.userId,
    p_name: name,
    p_street_address: street_address,
    p_city_state: city_state,
    p_location_description: location_description || null,
  });

  if (error) {
    const message = String(error.message || "Plant activation failed");
    if (message.includes("PLANT_QUOTA_EXCEEDED")) {
      return apiJson({ error: "PLANT_QUOTA_EXCEEDED" }, { status: 403 });
    }
    if (message.includes("COMPANY_FROZEN")) {
      return apiJson({ error: "COMPANY_FROZEN" }, { status: 403 });
    }
    if (message.includes("FORBIDDEN")) {
      return apiJson({ error: "Forbidden" }, { status: 403 });
    }
    if (message.includes("plants_company_normalized_name_key")) {
      return apiJson({ error: "PLANT_NAME_ALREADY_EXISTS" }, { status: 409 });
    }
    console.error('Plant activation failed', { companyId: context.companyId, code: error.code });
    return apiJson({ error: 'Unable to activate this plant right now.' }, { status: 500 });
  }

  const rpcPayload = Array.isArray(data) ? data[0] : data;
  const createdPlant = rpcPayload?.plant;
  if (!createdPlant?.id) return apiJson(rpcPayload ?? { success: true });

  const { data: plant, error: metadataError } = await admin
    .from("plants")
    .update({ plant_code, timezone, contact_email })
    .eq("company_id", context.companyId)
    .eq("id", createdPlant.id)
    .select(PLANT_FIELDS)
    .maybeSingle();

  if (metadataError) {
    return apiJson(
      { error: metadataError.code === "23505" ? "Plant code already exists in this company" : "Unable to save plant details" },
      { status: metadataError.code === "23505" ? 409 : 500 },
    );
  }
  if (getCurrentUserRole(context) === 'plant_manager' && context.seatId && plant?.id) {
    const { error: assignmentError } = await admin.from('seat_plant_assignments').insert({ company_id: context.companyId, seat_id: context.seatId, plant_id: plant.id, status: 'active' });
    if (assignmentError && assignmentError.code !== '23505') return apiJson({ error: 'Plant created, but its manager assignment could not be saved. Ask a Company Admin to assign it.' }, { status: 503 });
  }
  return apiJson({ ...rpcPayload, plant: plant ?? createdPlant });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'plants.manage')) return apiJson({ error: 'Only a Company Admin or assigned Plant Manager can manage plants.' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const id = String(body.id || '');
  const name = body.name === undefined ? undefined : String(body.name).trim();
  if (!id || (name !== undefined && !name)) return apiJson({ error: 'Plant ID and a valid name are required' }, { status: 400 });
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (name !== undefined) patch.name = name;
  for (const key of ['plant_code', 'timezone', 'contact_email', 'street_address', 'city_state', 'location_description'] as const) {
    if (body[key] !== undefined) patch[key] = optionalText(body[key]);
  }
  if (patch.street_address === null || patch.city_state === null) {
    return apiJson({ error: 'Complete address and city/state are required' }, { status: 400 });
  }
  if (!context.isOwner && !await canUsePlant(context, id)) return apiJson({ error: 'You do not have access to this plant.' }, { status: 403 });
  const { data, error } = await getSupabaseAdmin().from('plants').update(patch).eq('company_id', context.companyId).eq('id', id).select(PLANT_FIELDS).maybeSingle();
  if (error) return apiJson({ error: error.code === '23505' ? 'Plant code already exists in this company' : 'Unable to update plant' }, { status: error.code === '23505' ? 409 : 500 });
  if (!data) return apiJson({ error: 'Plant not found' }, { status: 404 });
  return apiJson({ success: true, plant: data });
}

