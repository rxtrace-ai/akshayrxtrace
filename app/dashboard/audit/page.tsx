'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';

type AuditRow = {
  id: string;
  created_at: string;
  actor: string | null;
  actor_user_id: string | null;
  actor_role: string | null;
  action: string;
  status: 'success' | 'failed';
  plant_id: string | null;
  production_line_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  request_id: string | null;
  previous_state: unknown;
  new_state: unknown;
  error_reason: string | null;
  metadata: unknown;
  device_metadata: unknown;
};
type ScopeOption = { id: string; name: string; plant_id?: string; plant_code?: string | null; line_code?: string | null };
type SkuOption = { sku_code: string; sku_name: string };
type UnitOption = { sku_code: string; batch: string | null };

const inputClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const actionGroups = [
  ['generation', 'Code generation'],
  ['aggregation', 'Aggregation'],
  ['shipment', 'Shipments'],
  ['printing', 'Printing'],
  ['regulatory', 'Regulatory activity'],
  ['erp', 'ERP imports'],
  ['user', 'User and access'],
  ['security', 'Security activity'],
] as const;

function metadataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function businessReference(row: AuditRow): string {
  const metadata = metadataOf(row.metadata);
  for (const key of ['sku_code', 'batch', 'serial', 'sscc', 'shipment_number']) {
    const value = metadata[key];
    if (typeof value === 'string' && value) return value;
  }
  return row.resource_id && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(row.resource_id) ? row.resource_id : '';
}

function hideTechnicalIds(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[details omitted]';
  if (Array.isArray(value)) return value.slice(0, 100).map((entry) => hideTechnicalIds(entry, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/(^|_)(id|ids)$|request_id|company_id|user_id|actor_user_id|plant_id|production_line_id/i.test(key)) continue;
      result[key] = hideTechnicalIds(child, depth + 1);
    }
    return result;
  }
  if (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) return '[technical reference hidden]';
  return value;
}

function pretty(value: unknown) {
  return JSON.stringify(hideTechnicalIds(value ?? {}), null, 2);
}

function isUuid(value: string | null) {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value));
}

export default function AuditPage() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const [sku, setSku] = useState('');
  const [batch, setBatch] = useState('');
  const [serial, setSerial] = useState('');
  const [sscc, setSscc] = useState('');
  const [shipmentNumber, setShipmentNumber] = useState('');
  const [actionGroup, setActionGroup] = useState('');
  const [status, setStatus] = useState('');
  const [actorId, setActorId] = useState('');
  const [role, setRole] = useState('');
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [requestId, setRequestId] = useState('');
  const [eventType, setEventType] = useState('');
  const [databaseOperation, setDatabaseOperation] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [sort, setSort] = useState<'desc' | 'asc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const [plants, setPlants] = useState<ScopeOption[]>([]);
  const [lines, setLines] = useState<ScopeOption[]>([]);
  const [skus, setSkus] = useState<SkuOption[]>([]);
  const [units, setUnits] = useState<UnitOption[]>([]);
  const [appliedParams, setAppliedParams] = useState(() => new URLSearchParams());

  const filterParams = useMemo(() => {
    const params = new URLSearchParams();
    const values: Array<[string, string]> = [
      ['from', from], ['to', to], ['plant_id', plantId], ['line_id', lineId],
      ['sku', sku], ['batch', batch], ['serial', serial], ['sscc', sscc], ['shipment_number', shipmentNumber],
      ['action_group', actionGroup], ['status', status],
      ['user_id', actorId], ['role', role], ['action', action], ['resource_type', resourceType],
      ['resource_id', resourceId], ['request_id', requestId], ['event_type', eventType], ['database_operation', databaseOperation],
    ];
    for (const [key, value] of values) if (value) params.set(key, value);
    return params;
  }, [from, to, plantId, lineId, sku, batch, serial, sscc, shipmentNumber, actionGroup, status, actorId, role, action, resourceType, resourceId, requestId, eventType, databaseOperation]);

  const fetchLogs = useCallback(async (targetPage: number, filters: URLSearchParams) => {
    setPage(targetPage);
    setLoading(true);
    setError('');
    setDenied(false);
    try {
      const params = new URLSearchParams(filters);
      params.set('page', String(targetPage));
      params.set('page_size', '25');
      params.set('sort', sort);
      const response = await fetch(`/api/audit/logs?${params.toString()}`, { cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (response.status === 401 || response.status === 403) {
        setRows([]);
        setTotal(0);
        setTotalPages(0);
        setDenied(true);
        setError(body?.error || 'Your role does not have access to audit activity.');
        return;
      }
      if (!response.ok) throw new Error(body?.error || 'Unable to load activity right now.');
      setRows(Array.isArray(body?.items) ? body.items : []);
      setTotal(Number(body?.total || 0));
      setTotalPages(Number(body?.total_pages || 0));
    } catch (cause) {
      setRows([]);
      setTotal(0);
      setTotalPages(0);
      setError(cause instanceof Error ? cause.message : 'Unable to load activity right now.');
    } finally {
      setLoading(false);
    }
  }, [sort]);

  useEffect(() => { void fetchLogs(1, appliedParams); }, [fetchLogs, appliedParams]);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch('/api/user/permissions/context', { cache: 'no-store' }).then((response) => response.json()),
      fetch('/api/skus', { cache: 'no-store' }).then((response) => response.json()),
      fetch('/api/skus?scope=unit_master', { cache: 'no-store' }).then((response) => response.json()),
    ]).then(([context, skuBody, unitBody]) => {
      if (!active) return;
      if (Array.isArray(context?.permissions)) setPermissions(context.permissions);
      setPlants(Array.isArray(context?.plants) ? context.plants : []);
      setLines(Array.isArray(context?.lines) ? context.lines : []);
      setSkus(Array.isArray(skuBody?.skus) ? skuBody.skus : []);
      setUnits(Array.isArray(unitBody?.items) ? unitBody.items : []);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const permittedLines = useMemo(() => lines.filter((line) => !plantId || line.plant_id === plantId), [lines, plantId]);
  const batchOptions = useMemo(() => [...new Set(units.filter((unit) => (!sku || unit.sku_code === sku) && unit.batch).map((unit) => String(unit.batch)))].sort(), [units, sku]);
  const plantNames = useMemo(() => new Map(plants.map((plant) => [plant.id, plant.name])), [plants]);
  const lineNames = useMemo(() => new Map(lines.map((line) => [line.id, line.name])), [lines]);
  const canExport = Boolean(permissions?.includes('audit.view') && permissions.includes('export.reports'));
  const exportUrl = (format: 'csv' | 'pdf') => {
    const params = new URLSearchParams(appliedParams);
    params.set('type', 'audit');
    params.set('format', format);
    return `/api/audit/export?${params.toString()}`;
  };

  function applyFilters() {
    setAppliedParams(new URLSearchParams(filterParams));
  }

  function clearFilters() {
    setFrom(''); setTo(''); setPlantId(''); setLineId(''); setSku(''); setBatch(''); setSerial(''); setSscc(''); setShipmentNumber('');
    setActionGroup(''); setStatus(''); setActorId(''); setRole(''); setAction(''); setResourceType(''); setResourceId(''); setRequestId(''); setEventType(''); setDatabaseOperation('');
    setAppliedParams(new URLSearchParams());
  }

  if (denied) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <section role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-6">
          <h1 className="text-2xl font-semibold text-slate-900">Audit activity is unavailable</h1>
          <p className="mt-2 text-sm text-slate-700">{error || 'Your role does not have access to audit activity.'}</p>
          <p className="mt-2 text-sm text-slate-600">Ask a Company Admin to review your role if you need access to this report.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold text-slate-900">Audit &amp; Activity</h1>
          <p className="mt-1 text-sm text-slate-600">Search activity in your company and permitted plant or line scope.</p>
        </div>
        <Link href="/dashboard/audit/code-generation" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Code generation log
        </Link>
      </div>

      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-4 rounded-md bg-teal-50 px-3 py-2 text-sm text-teal-900">Company and signed-in user are applied automatically. Search by SKU, batch, serial, SSCC, or shipment number; plant and line are optional.</div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium text-slate-600">Plant<select className={`${inputClass} mt-1`} value={plantId} onChange={(event) => { setPlantId(event.target.value); setLineId(''); }}><option value="">All permitted plants</option>{plants.map((plant) => <option key={plant.id} value={plant.id}>{plant.name}{plant.plant_code ? ` (${plant.plant_code})` : ''}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Production line<select className={`${inputClass} mt-1`} value={lineId} onChange={(event) => setLineId(event.target.value)}><option value="">All permitted lines</option>{permittedLines.map((line) => <option key={line.id} value={line.id}>{line.name}{line.line_code ? ` (${line.line_code})` : ''}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">SKU<select className={`${inputClass} mt-1`} value={sku} onChange={(event) => { setSku(event.target.value); setBatch(''); }}><option value="">All SKUs</option>{skus.map((item) => <option key={item.sku_code} value={item.sku_code}>{item.sku_name} ({item.sku_code})</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Batch<select className={`${inputClass} mt-1`} value={batch} onChange={(event) => setBatch(event.target.value)}><option value="">All batches</option>{batchOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Serial number<input className={`${inputClass} mt-1`} value={serial} onChange={(event) => setSerial(event.target.value)} placeholder="Enter a serial number" /></label>
          <label className="text-xs font-medium text-slate-600">SSCC<input className={`${inputClass} mt-1`} value={sscc} onChange={(event) => setSscc(event.target.value)} placeholder="Enter an SSCC" /></label>
          <label className="text-xs font-medium text-slate-600">Shipment number<input className={`${inputClass} mt-1`} value={shipmentNumber} onChange={(event) => setShipmentNumber(event.target.value)} placeholder="Enter a shipment number" /></label>
          <label className="text-xs font-medium text-slate-600">Action<select className={`${inputClass} mt-1`} value={actionGroup} onChange={(event) => setActionGroup(event.target.value)}><option value="">All activity</option>{actionGroups.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">From<input type="date" className={`${inputClass} mt-1`} value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="text-xs font-medium text-slate-600">To<input type="date" className={`${inputClass} mt-1`} value={to} onChange={(event) => setTo(event.target.value)} /></label>
          <label className="text-xs font-medium text-slate-600">Result<select className={`${inputClass} mt-1`} value={status} onChange={(event) => setStatus(event.target.value)}><option value="">Success and failure</option><option value="success">Success</option><option value="failed">Failure</option></select></label>
        </div>
        <details className="mt-4" open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-sm font-medium text-teal-800">Advanced filters</summary>
          <div className="mt-3 grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-slate-600">Technical support reference<input className={`${inputClass} mt-1`} value={requestId} onChange={(event) => setRequestId(event.target.value)} placeholder="Request reference" /></label>
            <label className="text-xs font-medium text-slate-600">Resource ID<input className={`${inputClass} mt-1`} value={resourceId} onChange={(event) => setResourceId(event.target.value)} placeholder="Technical resource ID" /></label>
            <label className="text-xs font-medium text-slate-600">Resource type<input className={`${inputClass} mt-1`} value={resourceType} onChange={(event) => setResourceType(event.target.value)} placeholder="e.g. shipments" /></label>
            <label className="text-xs font-medium text-slate-600">Actor/user ID<input className={`${inputClass} mt-1`} value={actorId} onChange={(event) => setActorId(event.target.value)} placeholder="Technical actor ID" /></label>
            <label className="text-xs font-medium text-slate-600">Actor role<select className={`${inputClass} mt-1`} value={role} onChange={(event) => setRole(event.target.value)}><option value="">All roles</option><option value="company_admin">Company Admin</option><option value="plant_manager">Plant Manager</option><option value="line_supervisor">Line Supervisor</option><option value="operator">Operator</option><option value="auditor">Auditor</option><option value="viewer">Viewer</option></select></label>
            <label className="text-xs font-medium text-slate-600">Technical event type<input className={`${inputClass} mt-1`} value={eventType} onChange={(event) => setEventType(event.target.value)} placeholder="Event type" /></label>
            <label className="text-xs font-medium text-slate-600">Database operation<select className={`${inputClass} mt-1`} value={databaseOperation} onChange={(event) => setDatabaseOperation(event.target.value)}><option value="">Any operation</option><option value="INSERT">Insert</option><option value="UPDATE">Update</option><option value="DELETE">Delete</option></select></label>
            <label className="text-xs font-medium text-slate-600">Exact action<input className={`${inputClass} mt-1`} value={action} onChange={(event) => setAction(event.target.value)} placeholder="Technical action name" /></label>
          </div>
        </details>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-60" onClick={applyFilters} disabled={loading}>{loading ? 'Loading…' : 'Search activity'}</button>
          <button type="button" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700" onClick={clearFilters}>Clear filters</button>
          {canExport ? <a href={exportUrl('csv')} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Export CSV</a> : null}
          {canExport ? <a href={exportUrl('pdf')} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Export PDF</a> : null}
          <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">Sort
            <select className="rounded-md border border-slate-300 px-2 py-2" value={sort} onChange={(event) => setSort(event.target.value as 'asc' | 'desc')}><option value="desc">Newest first</option><option value="asc">Oldest first</option></select>
          </label>
          <span className="text-sm text-slate-500">{total.toLocaleString()} records</span>
        </div>
      </section>

      {error ? <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="hidden grid-cols-12 gap-3 border-b bg-slate-50 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500 md:grid">
          <div className="col-span-2">Timestamp</div><div className="col-span-2">Actor and role</div><div className="col-span-4">Activity</div><div className="col-span-2">Record</div><div className="col-span-1">Result</div><div className="col-span-1">Details</div>
        </div>
        {loading && rows.length === 0 ? <div className="p-8 text-center text-sm text-slate-500">Loading activity…</div> : null}
        {!loading && !error && rows.length === 0 ? <div className="p-8 text-center text-sm text-slate-500">No activity found. Try another SKU, batch, serial, shipment, or date range.</div> : null}
        {rows.map((row) => {
          const metadata = metadataOf(row.metadata);
          const actorName = typeof metadata.actor_name === 'string' ? metadata.actor_name : row.actor;
          const location = row.production_line_id ? lineNames.get(row.production_line_id) : row.plant_id ? plantNames.get(row.plant_id) : null;
          const reference = businessReference(row);
          return (
            <div key={row.id} className="grid grid-cols-1 gap-2 border-b border-slate-100 px-4 py-3 text-sm md:grid-cols-12 md:gap-3">
              <time className="text-xs text-slate-500 md:col-span-2" dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time>
              <div className="min-w-0 md:col-span-2"><span className="block truncate font-medium text-slate-800">{actorName && !isUuid(actorName) ? actorName : 'Company user'}</span><span className="text-xs capitalize text-slate-500">{row.actor_role?.replaceAll('_', ' ') || 'role unavailable'}</span></div>
              <div className="md:col-span-4"><p className="text-slate-800">{row.action.replaceAll('.', ' ').replaceAll('_', ' ')}{location ? ` · ${location}` : ''}</p></div>
              <div className="truncate text-xs text-slate-600 md:col-span-2">{reference || row.resource_type?.replaceAll('_', ' ') || 'Activity'}</div>
              <div className={`text-xs font-semibold capitalize md:col-span-1 ${row.status === 'failed' ? 'text-red-700' : 'text-emerald-700'}`}>{row.status}</div>
              <div className="md:col-span-1"><button type="button" className="text-sm font-medium text-teal-700 underline" onClick={() => setSelected(row)}>View</button></div>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-xs text-slate-500">Page {page} of {Math.max(totalPages, 1)}</span>
          <div className="flex gap-2">
            <button type="button" className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50" disabled={page <= 1 || loading} onClick={() => void fetchLogs(page - 1, appliedParams)}>Previous</button>
            <button type="button" className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50" disabled={page >= totalPages || loading} onClick={() => void fetchLogs(page + 1, appliedParams)}>Next</button>
          </div>
        </div>
      </section>

      {selected ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="audit-detail-title" className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-lg bg-white p-5 shadow-xl">
          <div className="mb-4 flex items-start justify-between gap-4"><div><h2 id="audit-detail-title" className="text-xl font-semibold text-slate-900">Activity details</h2><p className="mt-1 text-sm text-slate-600">{selected.action.replaceAll('.', ' ').replaceAll('_', ' ')}</p></div><button type="button" onClick={() => setSelected(null)} className="rounded border border-slate-300 px-3 py-1.5 text-sm">Close</button></div>
          <dl className="mb-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"><div><dt className="text-xs text-slate-500">Timestamp</dt><dd>{new Date(selected.created_at).toLocaleString()}</dd></div><div><dt className="text-xs text-slate-500">Plant / line</dt><dd>{selected.production_line_id ? lineNames.get(selected.production_line_id) || 'Permitted line' : selected.plant_id ? plantNames.get(selected.plant_id) || 'Permitted plant' : 'Company-wide activity'}</dd></div><div><dt className="text-xs text-slate-500">Result</dt><dd>{selected.status}{selected.error_reason ? ` · ${selected.error_reason}` : ''}</dd></div><div><dt className="text-xs text-slate-500">Record</dt><dd>{businessReference(selected) || selected.resource_type?.replaceAll('_', ' ') || 'Activity'}</dd></div></dl>
          <div className="grid gap-4 lg:grid-cols-2">{[['Previous state', selected.previous_state], ['New state', selected.new_state], ['Metadata', selected.metadata], ['Device metadata', selected.device_metadata]].map(([label, value]) => <div key={String(label)}><h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{String(label)}</h3><pre className="max-h-56 overflow-auto rounded bg-slate-50 p-3 text-xs text-slate-700">{pretty(value)}</pre></div>)}</div>
        </section>
      </div> : null}
    </main>
  );
}
