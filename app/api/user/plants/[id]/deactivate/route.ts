import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { writeAuditLog } from "@/lib/audit";
import { canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const params = await ctx.params;
  const { context, response } = await phase1Context(false, _req);
  if (!context) return response!;
  if (!hasPermission(context, 'plants.manage')) return apiJson({ error: 'Only a Company Admin or assigned Plant Manager can manage plants.' }, { status: 403 });

  const plantId = String(params?.id || "").trim();
  if (!plantId) {
    return apiJson({ error: "Invalid plant id" }, { status: 400 });
  }

  if (!context.isOwner && !await canUsePlant(context, plantId)) return apiJson({ error: 'You do not have access to this plant.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data: existing, error: findError } = await admin
    .from("plants")
    .select("id, status")
    .eq("id", plantId)
    .eq("company_id", context.companyId)
    .maybeSingle();

  if (findError) {
    return apiJson({ error: 'Unable to check plant status right now.' }, { status: 500 });
  }

  if (!existing) {
    return apiJson({ error: "Plant not found" }, { status: 404 });
  }

  if (existing.status === "deactivated") {
    return apiJson({ success: true, already_deactivated: true });
  }

  const { data: updated, error: updateError } = await admin
    .from("plants")
    .update({
      status: "deactivated",
      activated_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", plantId)
    .eq("company_id", context.companyId)
    .select(
      "id, name, street_address, city_state, location_description, status, activated_at, created_at, updated_at"
    )
    .single();

  if (updateError) {
    return apiJson({ error: 'Unable to deactivate this plant right now.' }, { status: 500 });
  }

  try {
    await writeAuditLog({
      companyId: context.companyId,
      actor: context.userId,
      action: "PLANT_DEACTIVATED",
      status: "success",
      metadata: { plant_id: plantId },
    });
  } catch {
    // Non-blocking.
  }

  return apiJson({ success: true, plant: updated });
}
