import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getCurrentUserRole, phase1Context } from "@/lib/phase1/auth";

export async function getCompanyUserContext() {
  const { context } = await phase1Context();
  if (!context) return { ok: false as const, status: 401, error: "Sign in with an active company account." };
  if (getCurrentUserRole(context) !== "company_admin") return { ok: false as const, status: 403, error: "Only a Company Admin can manage handsets." };

  return {
    ok: true as const,
    userId: context.userId,
    companyId: context.companyId,
    supabase: getSupabaseAdmin(),
  };
}

export async function insertHandsetLog(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  companyId: string;
  handsetId?: string | null;
  createdBy?: string | null;
  eventType: string;
  metadata?: Record<string, unknown>;
}) {
  await params.supabase.from("handset_logs").insert({
    company_id: params.companyId,
    handset_id: params.handsetId ?? null,
    event_type: params.eventType,
    metadata: params.metadata ?? {},
    created_by: params.createdBy ?? null,
  });
}
