import { apiJson } from '@/lib/api/response';
import { supabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { resolveCompanyForUser } from "@/lib/company/resolve";
import { sendInviteEmail } from "@/lib/email";

const VALID_ROLES = new Set(["admin", "company_admin", "plant_manager", "line_supervisor", "operator", "auditor", "viewer"]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function roleForRpc(role: string) {
  if (role === "company_admin") return "admin";
  if (role === "viewer") return "auditor";
  return role;
}

export async function POST(req: Request) {
  try {
  const supabase = await supabaseServer();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return apiJson({ success: false, error: "Permission denied" }, { status: 401 });

  const resolved = await resolveCompanyForUser(supabase, user.id, "id, company_name");
  if (!resolved) return apiJson({ success: false, error: "Permission denied" }, { status: 403 });

  let canInvite = resolved.isOwner;
  if (!canInvite) {
    const { data: inviterSeat, error } = await supabase.from("seats").select("id,role")
      .eq("company_id", resolved.companyId).eq("user_id", user.id).eq("status", "active").maybeSingle();
    if (error) {
      console.error("Seat invitation permission lookup failed", error);
      return apiJson({ success: false, error: "Database error" }, { status: 500 });
    }
    canInvite = Boolean(inviterSeat?.id && ["admin", "company_admin"].includes(String(inviterSeat.role || "").toLowerCase()));
  }
  if (!canInvite) return apiJson({ success: false, error: "Permission denied" }, { status: 403 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return apiJson({ success: false, error: "Invalid invitation details" }, { status: 400 });
  const email = String(body.email || "").trim().toLowerCase();
  const role = String(body.role || "operator").trim().toLowerCase();
  const fullName = String(body.full_name || "").trim();
  const plantIds = Array.isArray(body.plant_ids) ? [...new Set(body.plant_ids.map(String).filter(Boolean))] : [];
  const lineIds = Array.isArray(body.line_ids) ? [...new Set(body.line_ids.map(String).filter(Boolean))] : [];
  if (!EMAIL_PATTERN.test(email)) return apiJson({ success: false, error: "Invalid email" }, { status: 400 });
  if (!VALID_ROLES.has(role)) return apiJson({ success: false, error: "Select a valid role" }, { status: 400 });

  const admin = getSupabaseAdmin();
  if (plantIds.length) {
    const { data: plants, error } = await admin.from("plants").select("id").eq("company_id", resolved.companyId).in("id", plantIds);
    if (error) {
      console.error("Seat invitation plant validation failed", error);
      return apiJson({ success: false, error: "Database error" }, { status: 500 });
    }
    if ((plants || []).length !== plantIds.length) return apiJson({ success: false, error: "Selected plant is not available in this company" }, { status: 400 });
  }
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
    p_role: roleForRpc(role),
    p_plant_ids: plantIds,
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

  const seatId = String(rpcPayload.seat.id);
  const { data: seat, error: seatUpdateError } = await admin.from("seats").update({ full_name: fullName || null, role, updated_at: new Date().toISOString() })
    .eq("id", seatId).eq("company_id", resolved.companyId).select("*").single();
  if (seatUpdateError) {
    console.error("Seat invitation name/role update failed", seatUpdateError);
    return apiJson({ success: false, error: "Database error" }, { status: 500 });
  }
  if (validatedLines.length) {
    const { error: lineInsertError } = await admin.from("seat_line_assignments").insert(validatedLines.map((line) => ({ company_id: resolved.companyId, seat_id: seatId, plant_id: line.plant_id, production_line_id: line.id, status: "pending" })));
    if (lineInsertError) {
      console.error("Seat invitation line assignment failed", lineInsertError);
      return apiJson({ success: false, error: "Database error" }, { status: 500 });
    }
  }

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
