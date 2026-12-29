'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Boxes, QrCode, Smartphone, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { TOTAL_SSCC_KPI_LABEL } from '@/lib/dashboard/overviewMetrics';

type OverviewResponse = {
  role: string;
  company_id: string;
  company_name: string | null;
  subscription: {
    plan_name: string;
    is_free?: boolean;
    billing_cycle?: string | null;
    status: string;
    status_code:
      | 'active_subscription'
      | 'payment_due'
      | 'active_until_end_date'
      | 'subscription_cancelled'
      | 'subscription_expired'
      | 'no_active_plan';
    subscription_starts_at: string | null;
    subscription_ends_at: string | null;
    renewal_at: string | null;
  };
  entitlement: {
    seat_usage: number;
    seat_limit: number;
    generation_usage_total: number;
    generation_remaining_total: number;
    remaining: Record<string, number>;
    limits: Record<string, number>;
    state: string;
  };
  kpis: {
    total_skus: number;
    total_handsets: number;
    total_scans: number;
    total_seats: number;
    total_labels_generated: number;
    total_sscc_generated: number;
  };
  generation_breakdown: {
    units: number;
    boxes: number;
    cartons: number;
    pallets: number;
  };
  recent_activity?: Array<{
    id: string;
    action: string;
    status: string;
    metadata?: { description?: string };
    created_at: string;
  }>;
};

function SectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-4 animate-pulse rounded bg-gray-100" />
      ))}
    </div>
  );
}

function KpiCard({
  title,
  value,
  icon: Icon,
  href,
  loading,
}: {
  title: string;
  value: string;
  icon: LucideIcon;
  href?: string;
  loading?: boolean;
}) {
  const content = (
    <div className="rounded-lg border bg-white p-4 transition hover:shadow-md">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-gray-500">{title}</p>
          {loading ? (
            <div className="mt-2 h-8 w-20 animate-pulse rounded bg-gray-100" />
          ) : (
            <p className="mt-1 text-2xl font-semibold text-blue-700">{value}</p>
          )}
        </div>
        <Icon className="h-6 w-6 text-blue-600" />
      </div>
    </div>
  );

  return href ? <Link href={href}>{content}</Link> : content;
}

function getStatusBadgeClass(code: OverviewResponse['subscription']['status_code']) {
  if (code === 'active_subscription') return 'bg-emerald-100 text-emerald-800';
  if (code === 'payment_due') return 'bg-amber-100 text-amber-800';
  if (code === 'active_until_end_date') return 'bg-blue-100 text-blue-800';
  if (code === 'subscription_cancelled') return 'bg-rose-100 text-rose-700';
  if (code === 'subscription_expired') return 'bg-rose-100 text-rose-700';
  return 'bg-gray-100 text-gray-700';
}

function fmtNum(n: number | null | undefined) {
  return typeof n === 'number' ? n.toLocaleString('en-IN') : '-';
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '-';
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function DashboardPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [activity, setActivity] = useState<OverviewResponse['recent_activity']>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async (params?: { signal?: AbortSignal; includeActivity?: boolean; background?: boolean }) => {
    const { signal, includeActivity = false, background = false } = params || {};
    if (background) {
      setRefreshing(true);
    }
    const suffix = includeActivity ? '' : '?scope=core';
    const res = await fetch(`/api/dashboard/stats${suffix}`, { cache: 'no-store', signal });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(String((body as any)?.error || 'Failed to load overview'));
    const payload = body as OverviewResponse;
    setOverview((prev) => ({
      ...payload,
      recent_activity: payload.recent_activity || prev?.recent_activity || [],
    }));
    if (includeActivity) {
      setActivity(payload.recent_activity || []);
    }
    if (background) {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;

    (async () => {
      try {
        await refresh({ signal: controller.signal, includeActivity: true });
      } catch (err: any) {
        if (mounted) setError(String(err?.message || 'Failed to load overview'));
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    const refreshCore = () => {
      refresh({ signal: controller.signal, background: true }).catch(() => undefined);
    };

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshCore();
      }
    }, 60_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshCore();
      }
    };

    window.addEventListener('focus', refreshCore);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshCore);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (!controller.signal.aborted) controller.abort();
    };
  }, [refresh]);

  const breakdownTotal = useMemo(() => {
    if (!overview) return 0;
    return (
      overview.generation_breakdown.units +
      overview.generation_breakdown.boxes +
      overview.generation_breakdown.cartons +
      overview.generation_breakdown.pallets
    );
  }, [overview]);

  const planAction = useMemo(() => {
    const code = overview?.subscription.status_code;
    if (code === 'active_subscription' || code === 'active_until_end_date') {
      return { label: 'Manage Plan', tone: 'secondary' as const };
    }
    if (code === 'subscription_expired' || code === 'subscription_cancelled') {
      return { label: 'Reactivate Plan', tone: 'primary' as const };
    }
    return { label: 'Activate Plan', tone: 'primary' as const };
  }, [overview?.subscription.status_code]);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-blue-700">Dashboard Overview</h1>
          <p className="mt-1 text-gray-600">Single source summary for subscription, entitlements, and operations.</p>
        </div>
        <div className="flex items-center gap-3 text-sm text-gray-500">
          {refreshing ? <span>Refreshing...</span> : null}
          <button
            type="button"
            onClick={() => refresh({ includeActivity: true, background: true }).catch((err) => setError(String(err?.message || 'Failed to refresh overview')))}
            className="rounded border border-gray-200 px-3 py-1 text-gray-700 transition hover:bg-gray-50"
          >
            Refresh
          </button>
          <span>{overview?.company_name || 'RxTrace Company'}</span>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      ) : null}

      <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        {loading || !overview ? (
          <SectionSkeleton rows={4} />
        ) : overview.role !== 'company_admin' ? (
          <div className="rounded-xl border border-teal-100 bg-teal-50 px-4 py-4 text-sm text-teal-900">
            This dashboard shows generated labels and scan sessions from your assigned production lines. Company subscription and seat details are managed by a Company Admin.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm uppercase tracking-wide text-gray-500">Current Plan</p>
                <h2 className="text-xl font-semibold text-gray-900">{overview.subscription.plan_name}</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${getStatusBadgeClass(overview.subscription.status_code)}`}>
                  {overview.subscription.status}
                </span>
                <Link
                  href="/dashboard/subscription"
                  className={`inline-flex items-center rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    planAction.tone === 'primary'
                      ? 'bg-blue-600 text-white hover:bg-blue-700'
                      : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {planAction.label}
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
              <div className="rounded-xl border border-dashed border-gray-200 px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-gray-500">{overview.subscription.is_free ? 'Access' : 'Renews / Expires'}</p>
                <p className="text-sm font-semibold text-gray-900">
                  {overview.subscription.is_free ? 'Lifetime' : fmtDate(overview.subscription.renewal_at || overview.subscription.subscription_ends_at)}
                </p>
              </div>
              <div className="rounded-xl border border-dashed border-gray-200 px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-gray-500">Billing Cycle</p>
                <p className="text-sm font-semibold capitalize text-gray-900">
                  {overview.subscription.is_free ? 'Monthly quota' : overview.subscription.billing_cycle || '-'}
                </p>
              </div>
              <div className="rounded-xl border border-dashed border-gray-200 px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-gray-500">Seats Used / Total</p>
                <p className="text-sm font-semibold text-gray-900">
                  {fmtNum(overview.entitlement.seat_usage)} / {fmtNum(overview.entitlement.seat_limit)}
                </p>
              </div>
              <div className="rounded-xl border border-dashed border-gray-200 px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-gray-500">Code Quota Used</p>
                <p className="text-sm font-semibold text-gray-900">{fmtNum(overview.entitlement.generation_usage_total)}</p>
              </div>
              <div className="rounded-xl border border-dashed border-gray-200 px-4 py-3">
                <p className="text-xs uppercase tracking-wide text-gray-500">Code Quota Remaining</p>
                <p className="text-sm font-semibold text-gray-900">{fmtNum(overview.entitlement.generation_remaining_total)}</p>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
        <KpiCard title="Total SKUs" value={fmtNum(overview?.kpis.total_skus)} icon={QrCode} href="/dashboard/sku" loading={loading} />
        {overview?.role === 'company_admin' ? <KpiCard title="Total Handsets" value={fmtNum(overview?.kpis.total_handsets)} icon={Smartphone} loading={loading} /> : null}
        <KpiCard title="Total Scans" value={fmtNum(overview?.kpis.total_scans)} icon={Activity} href="/dashboard/scans" loading={loading} />
        {overview?.role === 'company_admin' ? <KpiCard title="Total Seats" value={fmtNum(overview?.kpis.total_seats)} icon={Users} href="/dashboard/seats" loading={loading} /> : null}
        <KpiCard title="Total Labels Generated" value={fmtNum(overview?.kpis.total_labels_generated)} icon={QrCode} loading={loading} />
        <KpiCard title={TOTAL_SSCC_KPI_LABEL} value={fmtNum(overview?.kpis.total_sscc_generated)} icon={Boxes} loading={loading} />
      </div>

      <div className="rounded-lg border bg-white p-6">
        <h2 className="mb-4 text-lg font-semibold text-slate-900">Code Generation Breakdown</h2>
        {loading || !overview ? (
          <SectionSkeleton rows={4} />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            {[
              { key: 'units', label: 'Units', value: overview.generation_breakdown.units },
              { key: 'boxes', label: 'Boxes', value: overview.generation_breakdown.boxes },
              { key: 'cartons', label: 'Cartons', value: overview.generation_breakdown.cartons },
              { key: 'pallets', label: 'Pallets', value: overview.generation_breakdown.pallets },
            ].map((item) => {
              const share = breakdownTotal > 0 ? ((item.value / breakdownTotal) * 100).toFixed(1) : '0.0';
              return (
                <div key={item.key} className="rounded-lg border border-gray-200 p-4">
                  <p className="text-sm text-gray-500">{item.label}</p>
                  <p className="mt-1 text-2xl font-semibold text-blue-700">{fmtNum(item.value)}</p>
                  <p className="mt-1 text-xs text-gray-500">{share}% share</p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="rounded-lg border bg-white p-6">
        <h2 className="mb-4 text-lg font-semibold">Recent Activity</h2>
        {loading ? (
          <SectionSkeleton rows={4} />
        ) : activity?.length ? (
          <ul className="space-y-3 text-sm text-gray-600">
            {activity.map((item) => (
              <li key={item.id} className="flex items-start gap-2">
                <span className={item.status === 'success' ? 'text-green-500' : item.status === 'error' ? 'text-red-500' : 'text-yellow-500'}>
                  {item.status === 'success' ? '[ok]' : item.status === 'error' ? '[x]' : '[!]'}
                </span>
                <div className="flex-1">
                  <span className="font-medium">{String(item.action || '').replace(/_/g, ' ')}</span>
                  {item.metadata?.description ? <span className="text-gray-500"> - {item.metadata.description}</span> : null}
                  <span className="ml-2 text-xs text-gray-400">
                    {new Date(item.created_at).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-500">No recent activity to display.</p>
        )}
      </div>
    </div>
  );
}
