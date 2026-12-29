import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { sendInviteEmail } from "@/lib/email";
import { canUsePlant, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';

const VALID_ROLES = new Set(["admin", "company_admin", "plant_manager", "line_supervisor", "operator", "auditor", "viewer"]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req: Request) {
  try {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return apiJson({ success: false, error: "Your role cannot invite users." }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data: company, error: companyError } = await admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle();
  if (companyError || !company) return apiJson({ success: false, error: 'Unable to load company details.' }, { status: 500 });
  const resolved = { companyId: context.companyId, company };
  const user = { id: context.userId };
  const actorRole = normalizeEnterpriseRole(context.seatRole, context.isOwner);

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return apiJson({ success: false, error: "Invalid invitation details" }, { status: 400 });
  const email = String(body.email || "").trim().toLowerCase();
  const role = String(body.role || "operator").trim().toLowerCase();
  const fullName = String(body.full_name || "").trim();
  if (fullName.length > 120) return apiJson({ success: false, error: "Name must be 120 characters or fewer." }, { status: 400 });
  const plantIds: string[] = Array.isArray(body.plant_ids) ? [...new Set((body.plant_ids as unknown[]).map(String).filter(Boolean))] : [];
  const lineIds: string[] = Array.isArray(body.line_ids) ? [...new Set((body.line_ids as unknown[]).map(String).filter(Boolean))] : [];
  if (!EMAIL_PATTERN.test(email)) return apiJson({ success: false, error: "Invalid email" }, { status: 400 });
  if (!VALID_ROLES.has(role)) return apiJson({ success: false, error: "Select a valid role" }, { status: 400 });
  if ((role === 'company_admin' || role === 'admin') && actorRole !== 'company_admin') return apiJson({ success: false, error: 'Only a Company Admin can assign Company Admin access.' }, { status: 403 });
  if (actorRole === 'plant_manager' && !['operator', 'line_supervisor'].includes(role)) return apiJson({ success: false, error: 'Plant Managers can assign Operator or Line Supervisor roles in their assigned plants.' }, { status: 403 });

  if (plantIds.length) {
    const { data: plants, error } = await admin.from("plants").select("id").eq("company_id", resolved.companyId).eq('status', 'active').in("id", plantIds);
    if (error) {
      console.error("Seat invitation plant validation failed", error);
      return apiJson({ success: false, error: "Database error" }, { status: 500 });
    }
    if ((plants || []).length !== plantIds.length) return apiJson({ success: false, error: "Selected plant is not available in this company" }, { status: 400 });
    if (actorRole === 'plant_manager') {
      for (const plantId of plantIds) if (!await canUsePlant(context, plantId)) return apiJson({ success: false, error: 'You can assign users only within your assigned plants.' }, { status: 403 });
    }
  }
  if (actorRole === 'plant_manager' && !plantIds.length) return apiJson({ success: false, error: 'Assign at least one of your plants before sending this invitation.' }, { status: 400 });
  if (['operator', 'line_supervisor'].includes(role) && !lineIds.length) return apiJson({ success: false, error: 'Assign this user to at least one production line.' }, { status: 400 });
  let validatedLines: Array<{ id: string; plant_id: string }> = [];
  if (lineIds.length) {
    const { data, error } = await admin.from("plant_production_lines").select("id,plant_id").eq("company_id", resolved.companyId).in("id", lineIds).eq("is_active", true);
    if (error) {
      console.error("Seat invitation line validation failed", error);
      return apiJson({ success: false, error: "Database error" }, { status: 500 });
    }
    validatedLines = (data || []) as Array<{ id: string; plant_id: string }>;
    if (!plantIds.length || validatedLines.length !== lineIds.length || validatedLines.some((line) => !plantIds.includes(line.plant_id))) {
      return apiJson({ success: false, error: "Selected production line must belong to an assigned company plant" }, { status: 400 });
    }
  }

  const { data: entitlementRaw, error: entitlementError } = await admin.rpc("get_company_entitlement_snapshot", {
    p_company_id: resolved.companyId,
    p_at: new Date().toISOString(),
  });
  if (entitlementError) {
    console.error("Seat invitation entitlement lookup failed", { companyId: resolved.companyId, error: entitlementError });
    return apiJson({ success: false, error: "Database error" }, { status: 500 });
  }
  const entitlement = Array.isArray(entitlementRaw) ? entitlementRaw[0] : entitlementRaw;
  const { data: countedSeats, error: pendingSeatError } = await admin.from("seats").select("id,status,normalized_email")
    .eq("company_id", resolved.companyId).in("status", ["active", "pending"]);
  if (pendingSeatError) {
    console.error("Seat invitation pending-seat lookup failed", { companyId: resolved.companyId, error: pendingSeatError });
    return apiJson({ success: false, error: "Database error" }, { status: 500 });
  }
  const existingSeat = (countedSeats || []).find((seat: any) => String(seat.normalized_email || seat.email || "").trim().toLowerCase() === email);
  if (existingSeat) return apiJson({ success: false, error: "Duplicate invitation" }, { status: 409 });
  const pendingCount = (countedSeats || []).filter((seat: any) => seat.status === "pending").length;
  const availableSeats = Number(entitlement?.remaining?.seat ?? 0) - pendingCount;
  if (Boolean(entitlement?.blocked) || ["NO_ACTIVE_SUBSCRIPTION", "TRIAL_CANCELLED", "TRIAL_EXPIRED"].includes(String(entitlement?.state || "")) || availableSeats <= 0) {
    return apiJson({ success: false, error: "Seat quota exceeded" }, { status: 403 });
  }

  const { data, error } = await admin.rpc("create_seat_invitation_atomic", {
    p_company_id: resolved.companyId,
    p_email: email,
    p_role: role,
    p_plant_ids: plantIds,
    p_line_ids: lineIds,
    p_full_name: fullName || null,
    p_invited_by: user.id,
  });
  if (error) {
    const detail = String(error.message || error);
    console.error("Seat invitation creation failed", { companyId: resolved.companyId, email, detail });
    if (/SEAT_QUOTA_EXCEEDED|SEAT_LIMIT_EXCEEDED|TRIAL_EXPIRED|NO_ACTIVE_SUBSCRIPTION|TRIAL_CANCELLED/.test(detail)) return apiJson({ success: false, error: "Seat quota exceeded" }, { status: 403 });
    if (/SEAT_ALREADY_EXISTS|DUPLICATE|INVITATION_ALREADY_EXISTS/.test(detail)) return apiJson({ success: false, error: "Duplicate invitation" }, { status: 409 });
    if (/INVALID_EMAIL/.test(detail)) return apiJson({ success: false, error: "Invalid email" }, { status: 400 });
    if (/FORBIDDEN/.test(detail)) return apiJson({ success: false, error: "Permission denied" }, { status: 403 });
    return apiJson({ success: false, error: "Database error" }, { status: 500 });
  }

  const rpcPayload = Array.isArray(data) ? data[0] : data;
  const appUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin).replace(/\/+$/, "");
  const token = typeof rpcPayload?.token === "string" ? rpcPayload.token : null;
  const path = typeof rpcPayload?.invite_url === "string" ? rpcPayload.invite_url : token ? `/invite/accept?token=${encodeURIComponent(token)}` : null;
  const invitationLink = path ? (/^https?:\/\//.test(path) ? path : `${appUrl}${path.startsWith("/") ? "" : "/"}${path}`) : null;
  if (!invitationLink || !rpcPayload?.seat) {
    console.error("Seat invitation RPC returned incomplete result", { companyId: resolved.companyId, email, rpcPayload });
    return apiJson({ success: false, error: "Invitation service error" }, { status: 500 });
  }

  const seat = rpcPayload.seat;

  let deliveryStatus: "sent" | "failed" = "failed";
  try {
    const mail = await sendInviteEmail({ to: email, companyName: String((resolved.company as any)?.company_name || "Your Company"), inviteUrl: invitationLink });
    if (mail?.success) deliveryStatus = "sent";
    else console.error("Seat invitation email service failed", mail);
  } catch (mailError) {
    console.error("Seat invitation email service failed", mailError);
  }
  return apiJson({ success: true, message: deliveryStatus === "sent" ? "Invitation sent successfully" : "Invitation created; email delivery failed. Copy the invitation link or resend.", invitationId: rpcPayload.invitation_id, invitationStatus: "pending", deliveryStatus, invitationLink, seat: { ...seat, status: "pending", email } });
  } catch (error) {
    console.error("Unexpected seat invitation service error", error);
    return apiJson({ success: false, error: "Invitation service error" }, { status: 500 });
  }
}
