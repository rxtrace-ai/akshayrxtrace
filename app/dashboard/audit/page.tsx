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

const inputClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';

function pretty(value: unknown) {
  return JSON.stringify(value ?? {}, null, 2);
}

function readable(row: AuditRow) {
  const actor = row.actor_role ? `${row.actor || 'System'} (${row.actor_role.replaceAll('_', ' ')})` : row.actor || 'System';
  const target = row.resource_type ? row.resource_type.replaceAll('_', ' ') : 'operation';
  const id = row.resource_id ? ` ${row.resource_id}` : '';
  const scope = row.production_line_id ? ` on line ${row.production_line_id}` : row.plant_id ? ` at plant ${row.plant_id}` : '';
  return `${actor} ${row.action.replaceAll('.', ' ').replaceAll('_', ' ')}${id} (${target})${scope}.`;
}

export default function AuditPage() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState('');
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [status, setStatus] = useState('');
  const [requestId, setRequestId] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [sort, setSort] = useState<'desc' | 'asc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const [currentCompany, setCurrentCompany] = useState<{ id: string; name: string } | null>(null);
  const [plants, setPlants] = useState<ScopeOption[]>([]);
  const [lines, setLines] = useState<ScopeOption[]>([]);

  const filterParams = useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of [
      ['from', from], ['to', to], ['company_id', companyId], ['plant_id', plantId], ['line_id', lineId],
      ['user_id', userId], ['role', role], ['action', action], ['resource_type', resourceType],
      ['status', status], ['request_id', requestId], ['q', search],
    ]) if (value) params.set(key, value);
    return params;
  }, [from, to, companyId, plantId, lineId, userId, role, action, resourceType, status, requestId, search]);

  const fetchLogs = useCallback(async (targetPage = 1) => {
    setPage(targetPage);
    setLoading(true);
    setError('');
    setDenied(false);
    try {
      const params = new URLSearchParams(filterParams);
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
  }, [filterParams, sort]);

  useEffect(() => { void fetchLogs(1); }, [fetchLogs]);

  useEffect(() => {
    let active = true;
    fetch('/api/user/permissions/context', { cache: 'no-store' }).then((response) => response.json()).then((body) => {
      if (!active) return;
      if (Array.isArray(body?.permissions)) setPermissions(body.permissions);
      if (body?.company?.id) setCurrentCompany({ id: String(body.company.id), name: String(body.company.name || 'Company') });
      setPlants(Array.isArray(body?.plants) ? body.plants : []);
      setLines(Array.isArray(body?.lines) ? body.lines : []);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const exportUrl = (format: 'csv' | 'pdf') => {
    const params = new URLSearchParams(filterParams);
    params.set('type', 'audit');
    params.set('format', format);
    return `/api/audit/export?${params.toString()}`;
  };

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

  const canExport = permissions?.includes('audit.view') && permissions.includes('export.reports');

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold text-slate-900">Audit &amp; Activity</h1>
          <p className="mt-1 text-sm text-slate-600">Search operational, user, integration, and security activity in your permitted scope.</p>
        </div>
        <Link href="/dashboard/audit/code-generation" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Code generation log
        </Link>
      </div>

      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium text-slate-600">From<input type="date" className={`${inputClass} mt-1`} value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="text-xs font-medium text-slate-600">To<input type="date" className={`${inputClass} mt-1`} value={to} onChange={(event) => setTo(event.target.value)} /></label>
          <label className="text-xs font-medium text-slate-600">Company<select className={`${inputClass} mt-1`} value={companyId} onChange={(event) => setCompanyId(event.target.value)}><option value="">Current company{currentCompany ? ` · ${currentCompany.name}` : ''}</option>{currentCompany ? <option value={currentCompany.id}>{currentCompany.name}</option> : null}</select></label>
          <label className="text-xs font-medium text-slate-600">Plant<select className={`${inputClass} mt-1`} value={plantId} onChange={(event) => { setPlantId(event.target.value); setLineId(''); }}><option value="">All accessible plants</option>{plants.map((plant) => <option key={plant.id} value={plant.id}>{plant.name}{plant.plant_code ? ` (${plant.plant_code})` : ''}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Production line<select className={`${inputClass} mt-1`} value={lineId} onChange={(event) => setLineId(event.target.value)}><option value="">All accessible lines</option>{lines.filter((line) => !plantId || line.plant_id === plantId).map((line) => <option key={line.id} value={line.id}>{line.name}{line.line_code ? ` (${line.line_code})` : ''}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">User ID<input className={`${inputClass} mt-1`} value={userId} onChange={(event) => setUserId(event.target.value)} placeholder="Actor user ID" /></label>
          <label className="text-xs font-medium text-slate-600">Role<select className={`${inputClass} mt-1`} value={role} onChange={(event) => setRole(event.target.value)}><option value="">All roles</option><option value="company_admin">Company Admin</option><option value="plant_manager">Plant Manager</option><option value="line_supervisor">Line Supervisor</option><option value="operator">Operator</option><option value="auditor">Auditor</option><option value="viewer">Viewer</option></select></label>
          <label className="text-xs font-medium text-slate-600">Action<input className={`${inputClass} mt-1`} value={action} onChange={(event) => setAction(event.target.value)} placeholder="Exact action" /></label>
          <label className="text-xs font-medium text-slate-600">Resource type<input className={`${inputClass} mt-1`} value={resourceType} onChange={(event) => setResourceType(event.target.value)} placeholder="e.g. shipments" /></label>
          <label className="text-xs font-medium text-slate-600">Result<select className={`${inputClass} mt-1`} value={status} onChange={(event) => setStatus(event.target.value)}><option value="">Success and failure</option><option value="success">Success</option><option value="failed">Failure</option></select></label>
          <label className="text-xs font-medium text-slate-600">Request ID<input className={`${inputClass} mt-1`} value={requestId} onChange={(event) => setRequestId(event.target.value)} placeholder="Request ID" /></label>
          <label className="text-xs font-medium text-slate-600">SKU, batch, serial, SSCC, shipment<input className={`${inputClass} mt-1`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search activity" /></label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-60" onClick={() => { setPage(1); void fetchLogs(1); }} disabled={loading}>{loading ? 'Loading…' : 'Apply filters'}</button>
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
          <div className="col-span-2">Timestamp</div><div className="col-span-2">Actor and role</div><div className="col-span-4">Activity</div><div className="col-span-2">Resource</div><div className="col-span-1">Result</div><div className="col-span-1">Details</div>
        </div>
        {loading && rows.length === 0 ? <div className="p-8 text-center text-sm text-slate-500">Loading activity…</div> : null}
        {!loading && !error && rows.length === 0 ? <div className="p-8 text-center text-sm text-slate-500">No activity found for the selected filters.</div> : null}
        {rows.map((row) => (
          <div key={row.id} className="grid grid-cols-1 gap-2 border-b border-slate-100 px-4 py-3 text-sm md:grid-cols-12 md:gap-3">
            <time className="text-xs text-slate-500 md:col-span-2" dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time>
            <div className="min-w-0 md:col-span-2"><span className="block truncate font-medium text-slate-800">{row.actor || 'System'}</span><span className="text-xs capitalize text-slate-500">{row.actor_role?.replaceAll('_', ' ') || 'role unavailable'}</span></div>
            <div className="md:col-span-4"><p className="text-slate-800">{readable(row)}</p>{row.request_id ? <p className="mt-1 truncate text-xs text-slate-500">Request {row.request_id}</p> : null}</div>
            <div className="truncate text-xs text-slate-600 md:col-span-2">{row.resource_type || '—'}{row.resource_id ? ` · ${row.resource_id}` : ''}</div>
            <div className={`text-xs font-semibold capitalize md:col-span-1 ${row.status === 'failed' ? 'text-red-700' : 'text-emerald-700'}`}>{row.status}</div>
            <div className="md:col-span-1"><button type="button" className="text-sm font-medium text-teal-700 underline" onClick={() => setSelected(row)}>View</button></div>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-xs text-slate-500">Page {page} of {Math.max(totalPages, 1)}</span>
          <div className="flex gap-2">
            <button type="button" className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50" disabled={page <= 1 || loading} onClick={() => { const next = page - 1; setPage(next); void fetchLogs(next); }}>Previous</button>
            <button type="button" className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50" disabled={page >= totalPages || loading} onClick={() => { const next = page + 1; setPage(next); void fetchLogs(next); }}>Next</button>
          </div>
        </div>
      </section>

      {selected ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="audit-detail-title" className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-lg bg-white p-5 shadow-xl">
          <div className="mb-4 flex items-start justify-between gap-4"><div><h2 id="audit-detail-title" className="text-xl font-semibold text-slate-900">Activity details</h2><p className="mt-1 text-sm text-slate-600">{readable(selected)}</p></div><button type="button" onClick={() => setSelected(null)} className="rounded border border-slate-300 px-3 py-1.5 text-sm">Close</button></div>
          <dl className="mb-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"><div><dt className="text-xs text-slate-500">Timestamp</dt><dd>{new Date(selected.created_at).toLocaleString()}</dd></div><div><dt className="text-xs text-slate-500">Request ID</dt><dd className="break-all">{selected.request_id || '—'}</dd></div><div><dt className="text-xs text-slate-500">Plant / line</dt><dd className="break-all">{selected.plant_id || '—'} / {selected.production_line_id || '—'}</dd></div><div><dt className="text-xs text-slate-500">Result / reason</dt><dd>{selected.status}{selected.error_reason ? ` · ${selected.error_reason}` : ''}</dd></div></dl>
          <div className="grid gap-4 lg:grid-cols-2">{[['Previous state', selected.previous_state], ['New state', selected.new_state], ['Metadata', selected.metadata], ['Device metadata', selected.device_metadata]].map(([label, value]) => <div key={String(label)}><h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{String(label)}</h3><pre className="max-h-56 overflow-auto rounded bg-slate-50 p-3 text-xs text-slate-700">{pretty(value)}</pre></div>)}</div>
        </section>
      </div> : null}
    </main>
  );
}
