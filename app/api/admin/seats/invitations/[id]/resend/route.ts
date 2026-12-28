import { apiJson } from "@/lib/api/response";
import { supabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { resolveCompanyForUser } from "@/lib/company/resolve";
import { sendInviteEmail } from "@/lib/email";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const supabase = await supabaseServer();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return apiJson({ success: false, error: "Permission denied" }, { status: 401 });
  const resolved = await resolveCompanyForUser(supabase, user.id, "id, company_name");
  if (!resolved) return apiJson({ success: false, error: "Permission denied" }, { status: 403 });
  const invitationId = String((await ctx.params).id || "").trim();
  if (!invitationId) return apiJson({ success: false, error: "Invitation not found" }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("resend_seat_invitation_atomic", {
    p_company_id: resolved.companyId,
    p_actor_user_id: user.id,
    p_invitation_id: invitationId,
  });
  if (error) {
    console.error("Seat invitation resend failed", { companyId: resolved.companyId, invitationId, error });
    const detail = String(error.message || "");
    if (/FORBIDDEN/.test(detail)) return apiJson({ success: false, error: "Permission denied" }, { status: 403 });
    if (/INVITATION_NOT_PENDING/.test(detail)) return apiJson({ success: false, error: "This invitation is no longer pending" }, { status: 409 });
    return apiJson({ success: false, error: "Invitation service error" }, { status: 500 });
  }
  const result = Array.isArray(data) ? data[0] : data;
  const appUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || new URL(_req.url).origin).replace(/\/+$/, "");
  const path = String(result?.invite_url || "");
  const invitationLink = /^https?:\/\//.test(path) ? path : `${appUrl}${path.startsWith("/") ? "" : "/"}${path}`;
  let deliveryStatus: "sent" | "failed" = "failed";
  try {
    const mail = await sendInviteEmail({ to: String(result?.email || ""), companyName: String((resolved.company as any)?.company_name || "Your Company"), inviteUrl: invitationLink });
    if (mail?.success) deliveryStatus = "sent";
    else console.error("Seat invitation resend delivery failed", mail);
  } catch (mailError) { console.error("Seat invitation resend delivery failed", mailError); }
  return apiJson({ success: true, message: deliveryStatus === "sent" ? "Invitation resent successfully" : "Invitation link refreshed; email delivery failed. Copy the link and share it.", invitationId: result?.invitation_id, invitationStatus: "pending", deliveryStatus, invitationLink });
}
