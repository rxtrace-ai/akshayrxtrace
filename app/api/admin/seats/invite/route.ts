import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { supabaseServer } from "@/lib/supabase/server";
import { resolveCompanyForUser } from "@/lib/company/resolve";
import { sendInviteEmail } from "@/lib/email";

function normalizeRole(raw: unknown): "admin" | "plant_manager" | "line_supervisor" | "operator" | "auditor" {
  const value = String(raw || "operator").trim().toLowerCase();
  if (["admin", "plant_manager", "line_supervisor", "operator", "auditor"].includes(value)) return value as ReturnType<typeof normalizeRole>;
  if (value === "viewer") return "auditor";
  return "operator";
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

  const resolved = await resolveCompanyForUser(supabase, user.id, "id, company_name");
  if (!resolved) {
    return apiJson({ error: "Forbidden" }, { status: 403 });
  }

  let canInvite = resolved.isOwner;
  if (!canInvite) {
    const { data: inviterSeat, error: inviterSeatError } = await supabase
      .from("seats")
      .select("id,role")
      .eq("company_id", resolved.companyId)
      .eq("user_id", user.id)
      .eq("status", "active")
      .maybeSingle();

    if (inviterSeatError) {
      return apiJson({ error: inviterSeatError.message }, { status: 500 });
    }

    canInvite = Boolean(inviterSeat?.id && ["admin", "company_admin"].includes(String(inviterSeat.role || "").toLowerCase()));
  }

  if (!canInvite) {
    return apiJson({ error: "FORBIDDEN" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const role = normalizeRole(body.role);
  const plantIds = Array.isArray(body.plant_ids)
    ? body.plant_ids.map((value: unknown) => String(value)).filter(Boolean)
    : [];

  if (!email || !email.includes("@")) {
    return apiJson({ error: "INVALID_EMAIL" }, { status: 400 });
  }
  if (plantIds.length === 0) {
    return apiJson({ error: "PLANT_SELECTION_REQUIRED" }, { status: 400 });
  }

  const { data, error } = await supabase.rpc("create_seat_invitation_atomic", {
    p_company_id: resolved.companyId,
    p_email: email,
    p_role: role,
    p_plant_ids: plantIds,
    p_invited_by: user.id,
  });

  if (error) {
    const message = String(error.message || "Seat invite failed");
    if (message.includes("SEAT_QUOTA_EXCEEDED") || message.includes("SEAT_LIMIT_EXCEEDED")) {
      return apiJson({ error: "SEAT_QUOTA_EXCEEDED" }, { status: 403 });
    }
    if (message.includes("PLANT_SELECTION_REQUIRED")) {
      return apiJson({ error: "PLANT_SELECTION_REQUIRED" }, { status: 400 });
    }
    if (message.includes("INVALID_PLANT_SELECTION")) {
      return apiJson({ error: "INVALID_PLANT_SELECTION" }, { status: 400 });
    }
    if (message.includes("SEAT_ALREADY_EXISTS")) {
      return apiJson({ error: "SEAT_ALREADY_EXISTS" }, { status: 409 });
    }
    if (message.includes("FORBIDDEN")) {
      return apiJson({ error: "FORBIDDEN" }, { status: 403 });
    }
    return apiJson({ error: message }, { status: 500 });
  }

  const rpcPayload = Array.isArray(data) ? data[0] : data;
  const appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin;
  const normalizedAppUrl = appUrl.replace(/\/+$/, "");
  const rpcInviteUrl = typeof rpcPayload?.invite_url === "string" ? rpcPayload.invite_url : null;
  const rpcToken = typeof rpcPayload?.token === "string" ? rpcPayload.token : null;

  const inviteUrl =
    rpcInviteUrl
      ? (rpcInviteUrl.startsWith("http://") || rpcInviteUrl.startsWith("https://")
          ? rpcInviteUrl
          : `${normalizedAppUrl}${rpcInviteUrl.startsWith("/") ? "" : "/"}${rpcInviteUrl}`)
      : (rpcToken ? `${normalizedAppUrl}/invite/accept?token=${encodeURIComponent(rpcToken)}` : null);

  let emailSent = false;
  let emailError: string | null = null;
  if (!inviteUrl) {
    emailError = "INVITE_LINK_UNAVAILABLE";
    console.error("Invite email failed", {
      reason: "INVITE_LINK_UNAVAILABLE",
      inviteEmail: email,
      companyId: resolved.companyId,
    });
  } else {
    try {
      const mailResult = await sendInviteEmail({
        to: email,
        companyName: String((resolved.company as any)?.company_name || "Your Company"),
        inviteUrl,
      });
      emailSent = Boolean(mailResult?.success);
      if (!emailSent && mailResult && "error" in mailResult) {
        emailError = `EMAIL_SEND_FAILED: ${String(mailResult.error || "Unknown provider error")}`;
      }
    } catch (err: any) {
      emailSent = false;
      emailError = err?.message || "EMAIL_SEND_FAILED";
    }
  }

  return apiJson({
    success: true,
    inviteCreated: true,
    emailSent,
    invite: {
      email,
      role,
      plant_ids: plantIds,
      status: "pending",
      expires_at: rpcPayload?.expires_at ?? null,
    },
    seat: rpcPayload?.seat || null,
    invitation_id: rpcPayload?.invitation_id || null,
    invite_url: inviteUrl,
    email_sent: emailSent,
    email_error: emailError,
  });
}

