import { NextRequest, NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getCompanyEntitlementSnapshot } from "@/lib/entitlement/canonical";
import { getOverviewGenerationMetrics } from "@/lib/dashboard/overviewMetrics";
import { getUnifiedSubscriptionStatus } from "@/lib/billing/subscriptionStatus";
import { getAccessiblePlantLineIds, getCurrentUserRole, phase1Context } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function getStatusView(params: {
  subscriptionStatus: Awaited<ReturnType<typeof getUnifiedSubscriptionStatus>>;
  entitlement: Awaited<ReturnType<typeof getCompanyEntitlementSnapshot>>;
}) {
  const { subscriptionStatus, entitlement } = params;

  if (
    subscriptionStatus.source === "subscription" &&
    subscriptionStatus.status === "active" &&
    subscriptionStatus.rawStatus === "cancelled"
  ) {
    return { label: "Active Until End Date", code: "active_until_end_date" as const };
  }
  if (subscriptionStatus.source === "subscription" && subscriptionStatus.status === "active") {
    return { label: "Active Subscription", code: "active_subscription" as const };
  }
  if (subscriptionStatus.source === "subscription" && subscriptionStatus.status === "pending") {
    return { label: "Payment Due", code: "payment_due" as const };
  }
  if (subscriptionStatus.source === "subscription" && subscriptionStatus.status === "cancelled") {
    return { label: "Plan Cancelled", code: "subscription_cancelled" as const };
  }
  if (subscriptionStatus.source === "subscription" && subscriptionStatus.status === "expired") {
    return { label: "Plan Expired", code: "subscription_expired" as const };
  }
  return { label: "No Active Plan", code: "no_active_plan" as const };
}

async function getRecentActivity(supabase: ReturnType<typeof getSupabaseAdmin>, companyId: string) {
  const { data, error } = await supabase
    .from("audit_logs")
    .select("id, action, status, metadata, created_at")
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) return [];
  return data ?? [];
}

async function getOverviewStats(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  companyId: string;
  companyName: string | null;
  includeActivity: boolean;
  debug: boolean;
}) {
  const { supabase, companyId, companyName, includeActivity, debug } = params;

  const [
    entitlement,
    subscriptionStatus,
    skuMasterResult,
    scansResult,
    seatsResult,
    handsetsResult,
    unitsResult,
    boxesResult,
    cartonsResult,
    palletsResult,
    recentActivity,
  ] = await Promise.all([
    getCompanyEntitlementSnapshot(supabase, companyId),
    getUnifiedSubscriptionStatus({ supabase: supabase as any, companyId }),
    supabase
      .from("unit_sku_master")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .is("deleted_at", null),
    supabase.from("scan_logs").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    supabase.from("seats").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("active", true),
    supabase
      .from("handsets")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("status", "ACTIVE")
      .is("disabled_at", null),
    supabase.from("labels_units").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    supabase.from("boxes").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    supabase.from("cartons").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    supabase.from("pallets").select("id", { count: "exact", head: true }).eq("company_id", companyId),
    includeActivity ? getRecentActivity(supabase, companyId) : Promise.resolve([]),
  ]);

  if (skuMasterResult.error) throw new Error(skuMasterResult.error.message);
  if (scansResult.error) throw new Error(scansResult.error.message);
  if (seatsResult.error) throw new Error(seatsResult.error.message);
  if (handsetsResult.error) throw new Error(handsetsResult.error.message);
  if (unitsResult.error) throw new Error(unitsResult.error.message);
  if (boxesResult.error) throw new Error(boxesResult.error.message);
  if (cartonsResult.error) throw new Error(cartonsResult.error.message);
  if (palletsResult.error) throw new Error(palletsResult.error.message);

  const subscription = subscriptionStatus.subscription || null;
  const planName = String((subscription as any)?.subscription_plan_templates?.name || "");
  const isFreePlan = planName.trim().toUpperCase() === "FREE";
  const statusView = getStatusView({ subscriptionStatus, entitlement });
  const showSubscriptionDetails =
    subscriptionStatus.source === "subscription" && subscriptionStatus.status === "active";

  const units = toNumber(unitsResult.count);
  const boxes = toNumber(boxesResult.count);
  const cartons = toNumber(cartonsResult.count);
  const pallets = toNumber(palletsResult.count);
  const { totalLabelsGenerated, totalSsccGenerated } = getOverviewGenerationMetrics({
    units,
    boxes,
    cartons,
    pallets,
  });

  const result = {
    company_id: companyId,
    company_name: companyName,
    subscription: {
      plan_name: showSubscriptionDetails
        ? (planName || "Active plan")
        : "No active plan",
      is_free: isFreePlan,
      billing_cycle: (subscription as any)?.billing_cycle || (subscription as any)?.subscription_plan_templates?.billing_cycle || null,
      status: statusView.label,
      status_code: statusView.code,
      subscription_starts_at: showSubscriptionDetails
        ? (subscription as any)?.start_date || (subscription as any)?.current_period_start || null
        : null,
      subscription_ends_at: showSubscriptionDetails ? (subscription as any)?.current_period_end || null : null,
      renewal_at: showSubscriptionDetails ? (subscription as any)?.renewal_date || (subscription as any)?.next_billing_at || null : null,
    },
    entitlement: {
      scanner_usage_policy: "SCANS_DO_NOT_CONSUME_GENERATION_QUOTA",
      seat_usage: toNumber(entitlement.usage.seat),
      seat_limit: toNumber(entitlement.limits.seat),
      generation_usage_total:
        toNumber(entitlement.usage.unit) +
        toNumber(entitlement.usage.box) +
        toNumber(entitlement.usage.carton) +
        toNumber(entitlement.usage.pallet),
      generation_remaining_total:
        toNumber(entitlement.remaining.unit) +
        toNumber(entitlement.remaining.box) +
        toNumber(entitlement.remaining.carton) +
        toNumber(entitlement.remaining.pallet),
      remaining: entitlement.remaining,
      limits: entitlement.limits,
      state: entitlement.state,
    },
    kpis: {
      total_skus: toNumber(skuMasterResult.count),
      total_handsets: toNumber(handsetsResult.count),
      total_scans: toNumber(scansResult.count),
      total_seats: toNumber(seatsResult.count),
      total_labels_generated: totalLabelsGenerated,
      total_sscc_generated: totalSsccGenerated,
    },
    generation_breakdown: {
      units,
      boxes,
      cartons,
      pallets,
    },
    recent_activity: recentActivity,
  };

  if (debug) {
    console.info("DASHBOARD_OVERVIEW_DEBUG", {
      company_id: companyId,
      subscription_status: result.subscription.status,
      entitlement_state: entitlement.state,
      kpis: result.kpis,
      generation_breakdown: result.generation_breakdown,
    });
  }

  return result;
}

export async function GET(request: NextRequest) {
  try {
    const { context, response } = await phase1Context(false, request);
    if (!context) return response!;
    const supabase = getSupabaseAdmin();
    const { data: company, error: companyError } = await supabase.from('companies').select('company_name').eq('id', context.companyId).maybeSingle();
    if (companyError || !company) return apiJson({ error: 'Company not found.' }, { status: 404 });

    if (getCurrentUserRole(context) !== 'company_admin') {
      const scope = await getAccessiblePlantLineIds(context);
      let batches: any[] = [];
      if (scope.lineIds.length) {
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await supabase.from('code_generation_batches').select('id,generation_family,generated_qty')
            .eq('company_id', context.companyId).in('production_line_id', scope.lineIds).in('status', ['SUCCESS', 'PARTIAL_FAILED']).range(offset, offset + 999);
          if (error) return apiJson({ error: 'Unable to load assigned line activity.' }, { status: 500 });
          batches.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
      }
      const counts = { units: 0, boxes: 0, cartons: 0, pallets: 0 };
      const batchIds = batches.map((batch) => String(batch.id));
      for (const [key, table] of [['units', 'labels_units'], ['boxes', 'boxes'], ['cartons', 'cartons'], ['pallets', 'pallets']] as const) {
        for (let start = 0; start < batchIds.length; start += 250) {
          const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq('company_id', context.companyId).in('generation_batch_id', batchIds.slice(start, start + 250));
          if (error) return apiJson({ error: 'Unable to count assigned line labels.' }, { status: 500 });
          counts[key] += Number(count || 0);
        }
      }
      const [{ count: skuCount }, { count: scanCount }] = await Promise.all([
        supabase.from('skus').select('id', { count: 'exact', head: true }).eq('company_id', context.companyId).is('deleted_at', null),
        scope.lineIds.length ? supabase.from('aggregation_sessions').select('id', { count: 'exact', head: true }).eq('company_id', context.companyId).in('production_line_id', scope.lineIds) : Promise.resolve({ count: 0 }),
      ]);
      const totalLabels = counts.units + counts.boxes + counts.cartons + counts.pallets;
      return apiJson({
        role: getCurrentUserRole(context), company_id: context.companyId, company_name: company.company_name,
        subscription: { plan_name: 'Managed by Company Admin', is_free: true, status: 'Company plan access', status_code: 'active_subscription', subscription_starts_at: null, subscription_ends_at: null, renewal_at: null },
        entitlement: { seat_usage: 0, seat_limit: 0, generation_usage_total: 0, generation_remaining_total: 0, remaining: {}, limits: {}, state: 'scoped' },
        kpis: { total_skus: skuCount || 0, total_handsets: 0, total_scans: scanCount || 0, total_seats: 0, total_labels_generated: totalLabels, total_sscc_generated: counts.boxes + counts.cartons + counts.pallets },
        generation_breakdown: counts, recent_activity: [], scope: { plant_ids: scope.plantIds, production_line_ids: scope.lineIds },
      });
    }

    const includeActivity = request.nextUrl.searchParams.get("scope") !== "core";
    const debug =
      request.nextUrl.searchParams.get("debug") === "1" ||
      String(process.env.DASHBOARD_OVERVIEW_DEBUG || "").toLowerCase() === "true";

    const stats = await getOverviewStats({
      supabase,
      companyId: context.companyId,
      companyName: (company.company_name as string) ?? null,
      includeActivity,
      debug,
    });

    return apiJson({ ...stats, role: 'company_admin' });
  } catch (err: any) {
    return apiJson({ error: err?.message || String(err) }, { status: 500 });
  }
}


