import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const params = await ctx.params;
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return apiJson({ error: 'Your role cannot deactivate seats.' }, { status: 403 });
  const actorRole = normalizeEnterpriseRole(context.seatRole, context.isOwner);

  const seatId = String(params?.id || "").trim();
  if (!seatId) {
    return apiJson({ error: "INVALID_SEAT_ID" }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  const { data: target, error: targetError } = await admin.from('seats').select('id,user_id,role').eq('company_id', context.companyId).eq('id', seatId).maybeSingle();
  if (targetError) return apiJson({ error: 'Unable to verify seat permissions.' }, { status: 500 });
  if (!target) return apiJson({ error: 'SEAT_NOT_FOUND' }, { status: 404 });
  if (target.user_id === context.userId) return apiJson({ error: 'You cannot deactivate your own seat.' }, { status: 403 });
  if (actorRole === 'plant_manager' && !['operator','line_supervisor'].includes(normalizeEnterpriseRole(target.role) || '')) return apiJson({ error: 'Plant Managers can deactivate only Operators and Line Supervisors.' }, { status: 403 });

  const { data, error } = await admin.rpc("deactivate_seat_atomic", {
    p_company_id: context.companyId,
    p_actor_user_id: context.userId,
    p_seat_id: seatId,
  });

  if (error) {
    const message = String(error.message || "Failed to deactivate seat");
    if (message.includes("SEAT_NOT_FOUND")) {
      return apiJson({ error: "SEAT_NOT_FOUND" }, { status: 404 });
    }
    if (message.includes("OWNER_SEAT_CANNOT_BE_DEACTIVATED")) {
      return apiJson({ error: "OWNER_SEAT_CANNOT_BE_DEACTIVATED" }, { status: 400 });
    }
    if (message.includes("FORBIDDEN")) {
      return apiJson({ error: "Forbidden" }, { status: 403 });
    }
    if (message.includes("COMPANY_NOT_FOUND")) {
      return apiJson({ error: "COMPANY_NOT_FOUND" }, { status: 404 });
    }
    console.error('Seat deactivation failed', { companyId: context.companyId, seatId, code: error.code });
    return apiJson({ error: 'Unable to deactivate this seat right now.' }, { status: 500 });
  }

  const payload = Array.isArray(data) ? data[0] : data;
  return apiJson(payload ?? { success: true });
}
