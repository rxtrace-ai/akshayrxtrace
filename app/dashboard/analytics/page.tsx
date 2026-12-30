'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, Boxes, ClipboardList, Globe2, PackageCheck, Printer, ShieldAlert, Truck } from 'lucide-react';

type Summary = Record<string, Record<string, number | string | null>>;
type ScopeOption = { id: string; name: string; plant_id?: string; plant_code?: string | null; line_code?: string | null };
const panels = [
  { key: 'production', title: 'Production', icon: Activity, report: 'production', fields: [
    ['units_generated', 'Units generated'], ['boxes_generated', 'Boxes generated'], ['cartons_generated', 'Cartons generated'], ['pallets_generated', 'Pallets generated'], ['failed_requests', 'Failed requests'], ['duplicate_attempts', 'Duplicate attempts'], ['reprints', 'Reprints'],
  ] },
  { key: 'aggregation', title: 'Aggregation', icon: Boxes, report: 'aggregation', fields: [
    ['accepted_scans', 'Accepted links'], ['rejected_scans', 'Rejected scans'], ['sessions', 'Sessions'], ['duplicate_attempts', 'Duplicate attempts'],
  ] },
  { key: 'printing', title: 'Printing', icon: Printer, report: 'printing', fields: [
    ['print_jobs', 'Print jobs'], ['successful_prints', 'Successful prints'], ['failed_prints', 'Failed prints'], ['damaged_labels', 'Damaged labels'], ['reprints', 'Reprints'], ['printer_availability', 'Printer connection events'], ['local_agent_status', 'Local agent'],
  ] },
  { key: 'shipments', title: 'Shipments', icon: Truck, report: 'shipments', fields: [
    ['created', 'Created'], ['dispatched', 'Dispatched'], ['received', 'Received'], ['pending', 'Pending'], ['incomplete_pallets', 'Incomplete pallets'], ['reconciliation_failures', 'Reconciliation failures'],
  ] },
  { key: 'regulatory', title: 'Regulatory', icon: Globe2, report: 'epcis', fields: [
    ['trusttags_files', 'TrustTags files'], ['epcis_12_exports', 'EPCIS 1.2 exports'], ['epcis_20_exports', 'EPCIS 2.0 exports'], ['files_downloaded', 'Files downloaded'], ['response_imports', 'Response imports'], ['accepted_records', 'Accepted records'], ['rejected_records', 'Rejected records'], ['pending_reconciliation', 'Pending reconciliation'],
  ] },
  { key: 'exceptions', title: 'Exceptions', icon: ShieldAlert, report: 'exceptions', fields: [
    ['failed_operations', 'Failed operations'], ['permission_denials', 'Permission denials'], ['duplicate_attempts', 'Duplicate attempts'], ['rejected_scans', 'Rejected scans'], ['failed_offline_syncs', 'Offline sync failures'], ['failed_erp_imports', 'Failed ERP imports'], ['invalid_gtins', 'Invalid GTINs'], ['missing_batches', 'Missing batches'], ['incomplete_hierarchies', 'Incomplete hierarchies'], ['total', 'Total exceptions'],
  ] },
];

function valueLabel(value: number | string | null | undefined) {
  if (value == null || value === 'not_reported') return 'Not reported';
  return typeof value === 'number' ? value.toLocaleString() : value;
}

export default function OperationalDashboardsPage() {
  const defaultFrom = useMemo(() => {
    const date = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }, []);
  const today = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(today);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [role, setRole] = useState('');
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const [plants, setPlants] = useState<ScopeOption[]>([]);
  const [lines, setLines] = useState<ScopeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [permissions, setPermissions] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setDenied(false);
    try {
      const params = new URLSearchParams({ from, to });
      if (plantId) params.set('plant_id', plantId);
      if (lineId) params.set('line_id', lineId);
      const response = await fetch(`/api/reports/operations?${params.toString()}`, { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (response.status === 401 || response.status === 403) setDenied(true);
      if (!response.ok || !body?.success) throw new Error(body?.error || 'Unable to load operational reporting right now.');
      setSummary(body.summary || {});
      setRole(String(body.role || ''));
    } catch (cause) {
      setSummary(null);
      setError(cause instanceof Error ? cause.message : 'Unable to load operational reporting right now.');
    } finally {
      setLoading(false);
    }
  }, [from, to, plantId, lineId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    let active = true;
    fetch('/api/user/permissions/context', { cache: 'no-store' }).then((response) => response.json()).then((body) => {
      if (!active) return;
      if (Array.isArray(body?.permissions)) setPermissions(body.permissions);
      setPlants(Array.isArray(body?.plants) ? body.plants : []);
      setLines(Array.isArray(body?.lines) ? body.lines : []);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  function exportUrl(report: string, format: 'csv' | 'pdf') {
    const params = new URLSearchParams({ report, format, from, to });
    if (plantId) params.set('plant_id', plantId);
    if (lineId) params.set('line_id', lineId);
    return `/api/reports/export?${params.toString()}`;
  }

  if (denied) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <section role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-6">
          <h1 className="text-2xl font-semibold text-slate-900">Operational analytics is unavailable</h1>
          <p className="mt-2 text-sm text-slate-700">{error || 'Your role does not have access to operational summaries.'}</p>
          <p className="mt-2 text-sm text-slate-600">Ask a Company Admin to review your role if you need access to this report.</p>
        </section>
      </main>
    );
  }

  const canExport = Boolean(permissions?.includes('export.reports'));
  const hasActivity = Boolean(summary && Object.values(summary).some((section) =>
    Object.values(section).some((value) => typeof value === 'number' && value > 0),
  ));

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><div className="flex items-center gap-2 text-sm text-teal-700"><ClipboardList className="h-4 w-4" /> Operational reporting</div><h1 className="mt-1 text-3xl font-semibold text-slate-900">Operational Analytics</h1><p className="mt-1 text-sm text-slate-600">Event totals are limited to the current role’s permitted company, plant, or line scope.</p>{role ? <p className="mt-1 text-xs capitalize text-slate-500">Viewing as {role.replaceAll('_', ' ')}</p> : null}</div>
        {permissions?.includes('audit.view') ? <Link href="/dashboard/audit" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Open audit history</Link> : null}
      </div>

      <section className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="text-xs font-medium text-slate-600">From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1 block rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-600">To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="mt-1 block rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-600">Plant<select value={plantId} onChange={(event) => { setPlantId(event.target.value); setLineId(''); }} className="mt-1 block rounded-md border border-slate-300 px-3 py-2 text-sm"><option value="">All accessible plants</option>{plants.map((plant) => <option key={plant.id} value={plant.id}>{plant.name}{plant.plant_code ? ` (${plant.plant_code})` : ''}</option>)}</select></label>
        <label className="text-xs font-medium text-slate-600">Production line<select value={lineId} onChange={(event) => setLineId(event.target.value)} className="mt-1 block rounded-md border border-slate-300 px-3 py-2 text-sm"><option value="">All accessible lines</option>{lines.filter((line) => !plantId || line.plant_id === plantId).map((line) => <option key={line.id} value={line.id}>{line.name}{line.line_code ? ` (${line.line_code})` : ''}</option>)}</select></label>
        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{loading ? 'Loading…' : 'Refresh dashboards'}</button>
        <p className="ml-auto text-xs text-slate-500">Report window: up to 90 days</p>
      </section>

      {error ? <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
      {loading && summary === null ? <div role="status" className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading operational analytics…</div> : null}

      {!loading && !error && summary !== null && !hasActivity ? <div className="rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">No Phase 4.4 activity has been recorded for this date range. Try a different range or scope.</div> : null}

      {summary !== null ? <div className="grid gap-5 lg:grid-cols-2">
        {panels.map((panel) => {
          const Icon = panel.icon;
          const values = summary[panel.key] || {};
          return <section key={panel.key} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900"><Icon className="h-5 w-5 text-teal-700" />{panel.title}</h2>
              {canExport ? <div className="flex flex-wrap gap-3">
                <a className="text-xs font-medium text-teal-700 underline" href={exportUrl(panel.report, 'csv')}>CSV</a>
                <a className="text-xs font-medium text-teal-700 underline" href={exportUrl(panel.report, 'pdf')}>PDF</a>
                {panel.key === 'regulatory' ? <><a className="text-xs font-medium text-teal-700 underline" href={exportUrl('kenya', 'csv')}>Kenya CSV</a><a className="text-xs font-medium text-teal-700 underline" href={exportUrl('kenya', 'pdf')}>Kenya PDF</a><a className="text-xs font-medium text-teal-700 underline" href={exportUrl('erp', 'csv')}>ERP CSV</a><a className="text-xs font-medium text-teal-700 underline" href={exportUrl('erp', 'pdf')}>ERP PDF</a></> : null}
              </div> : null}
            </div>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {panel.fields.map(([key, label]) => <div key={key} className="rounded-md bg-slate-50 p-3"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 text-lg font-semibold text-slate-900">{valueLabel(values[key])}</dd></div>)}
            </dl>
          </section>;
        })}
      </div> : null}

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-start gap-3"><PackageCheck className="mt-0.5 h-5 w-5 text-teal-700" /><div><h2 className="font-semibold text-slate-900">About the totals</h2><p className="mt-1 text-sm text-slate-600">Counts come from recorded Phase 4.4 activity events. “Not reported” means the connected system does not currently provide that signal; the dashboard does not infer printer availability, incomplete pallets, or validation failures without an event.</p></div></div></section>
    </main>
  );
}
