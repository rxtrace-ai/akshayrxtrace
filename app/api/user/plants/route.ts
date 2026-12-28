import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { supabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { resolveCompanyForUser } from "@/lib/company/resolve";
import { getPlantEntitlement } from "@/lib/plants/entitlement";

const PLANT_FIELDS =
  "id, company_id, name, plant_code, street_address, city_state, timezone, contact_email, location_description, status, activated_at, created_at, updated_at";

const optionalText = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  return normalized || null;
};

export async function GET() {
  const supabase = await supabaseServer();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return apiJson({ error: "Unauthorized" }, { status: 401 });
  }

  const resolved = await resolveCompanyForUser(supabase, user.id, "id");
  if (!resolved || !resolved.isOwner) {
    return apiJson({ error: "Forbidden" }, { status: 403 });
  }

  const { data, error } = await supabase
    .from("plants")
    .select(`${PLANT_FIELDS}`)
    .eq("company_id", resolved.companyId)
    .order("created_at", { ascending: false });

  if (error) {
    return apiJson({ error: error.message }, { status: 500 });
  }

  const rows = data || [];
  const entitlement = await getPlantEntitlement(supabase, resolved.companyId);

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
  const supabase = await supabaseServer();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return apiJson({ error: "Unauthorized" }, { status: 401 });
  }

  const resolved = await resolveCompanyForUser(supabase, user.id, "id");
  if (!resolved || !resolved.isOwner) {
    return apiJson({ error: "Forbidden" }, { status: 403 });
  }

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

  const { data, error } = await supabase.rpc("activate_plant_atomic", {
    p_company_id: resolved.companyId,
    p_actor_user_id: user.id,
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
    return apiJson({ error: message }, { status: 500 });
  }

  const rpcPayload = Array.isArray(data) ? data[0] : data;
  const createdPlant = rpcPayload?.plant;
  if (!createdPlant?.id) return apiJson(rpcPayload ?? { success: true });

  const { data: plant, error: metadataError } = await getSupabaseAdmin()
    .from("plants")
    .update({ plant_code, timezone, contact_email })
    .eq("company_id", resolved.companyId)
    .eq("id", createdPlant.id)
    .select(PLANT_FIELDS)
    .maybeSingle();

  if (metadataError) {
    return apiJson(
      { error: metadataError.code === "23505" ? "Plant code already exists in this company" : "Unable to save plant details" },
      { status: metadataError.code === "23505" ? 409 : 500 },
    );
  }
  return apiJson({ ...rpcPayload, plant: plant ?? createdPlant });
}

export async function PATCH(req: Request) {
  const supabase = await supabaseServer();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return apiJson({ error: 'Unauthorized' }, { status: 401 });
  const resolved = await resolveCompanyForUser(supabase, user.id, 'id');
  if (!resolved || !resolved.isOwner) return apiJson({ error: 'Company owner access required' }, { status: 403 });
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
  const { data, error } = await getSupabaseAdmin().from('plants').update(patch).eq('company_id', resolved.companyId).eq('id', id).select(PLANT_FIELDS).maybeSingle();
  if (error) return apiJson({ error: error.code === '23505' ? 'Plant code already exists in this company' : 'Unable to update plant' }, { status: error.code === '23505' ? 409 : 500 });
  if (!data) return apiJson({ error: 'Plant not found' }, { status: 404 });
  return apiJson({ success: true, plant: data });
}

