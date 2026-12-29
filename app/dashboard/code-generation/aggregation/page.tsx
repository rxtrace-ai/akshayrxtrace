'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Level = 'box' | 'carton' | 'pallet';
type Session = { id: string; company_id?: string; parent_level: Level; parent_code: string; status: string; plant_id?: string | null; production_line_id?: string | null; expected_child_count?: number | null; expected_sku_code?: string | null; updated_at?: string };
type Scan = { id?: string; code: string; packaging_level: string; scan_status: string; detail?: string | null; scanned_at?: string };
type BulkLevel = 'unit' | 'box' | 'carton';
type BulkResult = { index: number; parent: string; child: string; status: 'accepted' | 'rejected'; reason: string; raw: string[] };

const childLevel = (level: Level) => level === 'box' ? 'unit' : level === 'carton' ? 'box' : 'carton';
const parentLevelForChild = (level: string): Level => level === 'unit' ? 'box' : level === 'box' ? 'carton' : 'pallet';

export default function AggregationPage() {
  const [level, setLevel] = useState<Level>('box');
  const [parent, setParent] = useState('');
  const [sku, setSku] = useState('');
  const [batch, setBatch] = useState('');
  const [expected, setExpected] = useState('');
  const [session, setSession] = useState<Session | null>(null);
  const [savedSessions, setSavedSessions] = useState<any[]>([]);
  const [bulkHistory, setBulkHistory] = useState<any[]>([]);
  const [code, setCode] = useState('');
  const [events, setEvents] = useState<Scan[]>([]);
  const [traceDetails, setTraceDetails] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'scan' | 'csv' | 'quantity' | 'history'>('scan');
  const [bulkLevel, setBulkLevel] = useState<BulkLevel>('unit');
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkRows, setBulkRows] = useState<BulkResult[]>([]);
  const [bulkRequestId, setBulkRequestId] = useState('');
  const [bulkProgress, setBulkProgress] = useState<{ total: number; validated: number; committed: number; failed: number; pending: number }>({ total: 0, validated: 0, committed: 0, failed: 0, pending: 0 });
  const [quantityParent, setQuantityParent] = useState('');
  const [quantityChildren, setQuantityChildren] = useState<Array<{ code: string; sku_code?: string; sku_id?: string | null; unit_sku_master_id?: string | null; batch?: string | null; gtin?: string | null; expiry?: string | null }>>([]);
  const [quantity, setQuantity] = useState('');
  const [exactCodes, setExactCodes] = useState<string[]>([]);
  const [quantityBatch, setQuantityBatch] = useState('');
  const [quantitySku, setQuantitySku] = useState('');
  const [plants, setPlants] = useState<Array<{ id: string; name: string }>>([]);
  const [lines, setLines] = useState<Array<{ id: string; name: string }>>([]);
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const pendingRequestIds = useRef(new Map<string, string>());

  const accepted = useMemo(() => events.filter((event) => event.scan_status === 'accepted').length, [events]);
  const rejected = useMemo(() => events.filter((event) => !['accepted', 'duplicate'].includes(event.scan_status)).length, [events]);
  const duplicates = useMemo(() => events.filter((event) => event.scan_status === 'duplicate').length, [events]);
  const missing = session?.expected_child_count == null ? null : Math.max(0, session.expected_child_count - accepted);

  useEffect(() => {
    void fetch('/api/aggregation/sessions', { cache: 'no-store' }).then((response) => response.json()).then((out) => { setSavedSessions(out.items || []); setBulkHistory(out.imports || []); }).catch(() => undefined);
  }, []);

  useEffect(() => { void fetch('/api/print/plants', { cache: 'no-store' }).then((response) => response.json()).then((out) => setPlants(out.items || [])).catch(() => setPlants([])); }, []);
  useEffect(() => {
    setLineId(''); setLines([]);
    if (!plantId) return;
    void fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plantId)}`, { cache: 'no-store' }).then((response) => response.json()).then((out) => setLines(out.items || [])).catch(() => setLines([]));
  }, [plantId]);

  useEffect(() => {
    if (!session?.company_id) { setTraceDetails(null); return; }
    void fetch(`/api/search?code=${encodeURIComponent(session.parent_code)}&company_id=${encodeURIComponent(session.company_id)}`, { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null).then((out) => setTraceDetails(out?.data || out || null)).catch(() => setTraceDetails(null));
  }, [session?.id, session?.parent_code, session?.status, session?.company_id]);

  function requestIdFor(key: string) {
    let id = pendingRequestIds.current.get(key);
    if (!id) { id = crypto.randomUUID(); pendingRequestIds.current.set(key, id); }
    return id;
  }

  async function request(path: string, body: unknown, acceptRecordedRejection = false) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await response.json();
    if (!response.ok && !(acceptRecordedRejection && response.status === 422 && out?.item)) throw new Error(out?.error || out?.errors?.[0] || 'Request failed');
    return out;
  }

  async function start() {
    setBusy(true); setMessage('');
    try {
      const key = `session-start:${level}:${parent.trim()}:${sku.trim()}:${batch.trim()}:${expected}:${plantId}:${lineId}`;
      const out = await request('/api/aggregation/sessions', { request_id: requestIdFor(key), parent_level: level, parent_code: parent.trim(), expected_sku_code: sku.trim() || null, expected_batch: batch.trim() || null, expected_child_count: expected ? Number(expected) : null, plant_id: plantId || null, production_line_id: lineId || null });
      pendingRequestIds.current.delete(key);
      setSession(out.item); setEvents(out.item.aggregation_scan_events || []); setSavedSessions((old) => [out.item, ...old]);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not start session'); }
    finally { setBusy(false); }
  }

  function resume(saved: any) { setSession(saved); setEvents(saved.aggregation_scan_events || []); setMessage('Session and prior scans loaded.'); }

  async function scan() {
    if (!session || !code.trim()) return;
    setBusy(true);
    try {
      const key = `scan:${session.id}:${childLevel(session.parent_level)}:${code.trim()}`;
      const out = await request(`/api/aggregation/sessions/${session.id}/scans`, { code: code.trim(), packaging_level: childLevel(session.parent_level), idempotency_key: requestIdFor(key) }, true);
      pendingRequestIds.current.delete(key);
      setEvents((old) => [...old, out.item]); setMessage(out.item.detail || 'Scan accepted'); setCode('');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Scan failed'); }
    finally { setBusy(false); }
  }

  async function complete() {
    if (!session) return;
    setBusy(true);
    try { const out = await request(`/api/aggregation/sessions/${session.id}/complete`, {}); setSession(out.item); setMessage(`Session completed with ${out.child_count} linked children.`); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Reconciliation failed'); }
    finally { setBusy(false); }
  }

  async function changeState(action: 'pause' | 'resume' | 'cancel') {
    if (!session) return;
    setBusy(true);
    try {
      const key = `state:${session.id}:${action}`;
      const out = await request(`/api/aggregation/sessions/${session.id}/state`, { action, request_id: requestIdFor(key) });
      pendingRequestIds.current.delete(key);
      setSession({ ...session, status: out.item.status, updated_at: new Date().toISOString() });
      setMessage(action === 'cancel' ? 'Session cancelled.' : action === 'pause' ? 'Session paused.' : 'Session resumed.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update session'); }
    finally { setBusy(false); }
  }

  async function deaggregate(childCode: string) {
    if (!session) return;
    const reason = window.prompt(`Reason for removing ${childCode}:`)?.trim();
    if (!reason) return;
    setBusy(true);
    try {
      const key = `correction:${session.id}:${childCode}:${reason}`;
      const out = await request('/api/aggregation/deaggregate', { parent_level: childLevel(session.parent_level), parent_code: session.parent_code, child_codes: [childCode], reason, request_id: requestIdFor(key), plant_id: session.plant_id, production_line_id: session.production_line_id });
      pendingRequestIds.current.delete(key);
      setMessage(out.duplicate ? 'Correction was already recorded.' : `Removed ${childCode}; audit event recorded.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Correction failed'); }
    finally { setBusy(false); }
  }

  async function prepareTrustTags() {
    if (!session) return;
    try {
      const out = await request('/api/regulatory/submissions', { request_id: crypto.randomUUID(), submission_type: 'aggregation', payload: { event_time: new Date().toISOString(), parent: { level: session.parent_level, sscc: session.parent_code }, children: events.filter((event) => event.scan_status === 'accepted').map((event) => ({ level: childLevel(session.parent_level), code: event.code })) } });
      setMessage(out.duplicate ? 'Existing idempotent submission record returned.' : 'Payload recorded as not connected; no live TrustTags request was sent.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not prepare portal payload'); }
  }

  async function previewBulk(file = bulkFile, level = bulkLevel, commit = false, rowsArg?: typeof quantityChildren) {
    if (!file && !rowsArg?.length) { setMessage('Choose a CSV file or exact child identifiers first.'); return; }
    setBusy(true); setMessage('');
    try {
      const body = new FormData(); body.set('level', level); body.set('commit', String(commit)); body.set('plant_id', plantId); body.set('production_line_id', lineId);
      const requestId = bulkRequestId || `${tab === 'csv' ? 'csv' : 'quantity'}:${crypto.randomUUID()}`; setBulkRequestId(requestId); body.set('request_id', requestId);
      if (file) body.set('file', file); else body.set('rows', JSON.stringify(rowsArg!.map((item) => ({ parent: quantityParent.trim(), child: item.code, raw: [quantityParent.trim(), item.code] }))));
      const response = await fetch('/api/aggregation/bulk', { method: 'POST', body }); const out = await response.json();
      if (!response.ok) throw new Error(out.error || 'Bulk aggregation request failed.');
      setBulkRows(out.rows || []); setBulkProgress({ total: out.total || 0, validated: out.validated || 0, committed: out.committed || 0, failed: out.failed || 0, pending: out.pending || 0 }); setMessage(commit ? `Bulk import ${out.request_id}: ${out.committed} committed, ${out.rejected} rejected.` : `Preview: ${out.accepted} accepted, ${out.rejected} rejected. Review rows before confirming.`); if (commit && !out.failed) setBulkRequestId('');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Bulk aggregation failed.'); }
    finally { setBusy(false); }
  }
  async function loadQuantityChildren() {
    setBusy(true); setMessage(''); setExactCodes([]);
    try { const response = await fetch(`/api/aggregation/available?level=${bulkLevel}&parent=${encodeURIComponent(quantityParent.trim())}&plant_id=${encodeURIComponent(plantId)}&production_line_id=${encodeURIComponent(lineId)}`, { cache: 'no-store' }); const out = await response.json(); if (!response.ok) throw new Error(out.error || 'Unable to load available children.'); setQuantityChildren(out.children || []); setMessage(`${out.children?.length || 0} compatible unassigned children available.`); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load children.'); }
    finally { setBusy(false); }
  }
  function downloadReconciliation() {
    if (!bulkRows.length) return;
    const csv = [['row', 'parent', 'child', 'status', 'reason'], ...bulkRows.map((row) => [row.index, row.parent, row.child, row.status, row.reason])].map((row) => row.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = 'aggregation-reconciliation.csv'; link.click(); URL.revokeObjectURL(link.href);
  }

  return <div className="mx-auto max-w-5xl space-y-6">
    <div><h1 className="text-3xl font-semibold">Physical Aggregation</h1><p className="mt-1 text-sm text-gray-600">Build and audit Unit → Box → Carton → Pallet relationships.</p></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Card><CardContent className="grid gap-3 pt-6 md:grid-cols-3"><div className="md:col-span-3"><b>Operational context</b><p className="text-sm text-gray-500">Aggregation records the selected plant, line, and signed-in operator.</p></div><div><Label>Plant</Label><Select value={plantId || 'none'} onValueChange={(value) => setPlantId(value === 'none' ? '' : value)}><SelectTrigger><SelectValue placeholder="Select plant" /></SelectTrigger><SelectContent><SelectItem value="none">Select plant</SelectItem>{plants.map((plant) => <SelectItem key={plant.id} value={plant.id}>{plant.name}</SelectItem>)}</SelectContent></Select></div><div><Label>Production line</Label><Select value={lineId || 'none'} onValueChange={(value) => setLineId(value === 'none' ? '' : value)} disabled={!plantId}><SelectTrigger><SelectValue placeholder="Select line" /></SelectTrigger><SelectContent><SelectItem value="none">Select line</SelectItem>{lines.map((line) => <SelectItem key={line.id} value={line.id}>{line.name}</SelectItem>)}</SelectContent></Select></div></CardContent></Card>
    <div className="flex flex-wrap gap-2">{(['scan', 'csv', 'quantity', 'history'] as const).map((key) => <Button key={key} variant={tab === key ? 'default' : 'outline'} onClick={() => setTab(key)}>{key === 'scan' ? 'Scan Mode' : key === 'csv' ? 'Bulk CSV' : key === 'quantity' ? 'Assign by Quantity' : 'History'}</Button>)}</div>
    {tab === 'csv' && <Card><CardHeader><CardTitle>Bulk CSV aggregation</CardTitle><CardDescription>Upload exact parent-child relationships. Preview row validation before committing accepted rows.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2"><div><Label>Aggregation level</Label><Select value={bulkLevel} onValueChange={(value: BulkLevel) => { setBulkLevel(value); setBulkRows([]); setBulkRequestId(''); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unit">Unit → Box</SelectItem><SelectItem value="box">Box → Carton</SelectItem><SelectItem value="carton">Carton → Pallet</SelectItem></SelectContent></Select></div><div className="flex items-end"><a className="rounded border px-3 py-2 text-sm" download={`aggregation-${bulkLevel}-template.csv`} href={`data:text/csv;charset=utf-8,${encodeURIComponent(bulkLevel === 'unit' ? 'parent_box_sscc,unit_serial\n' : bulkLevel === 'box' ? 'parent_carton_sscc,box_sscc\n' : 'parent_pallet_sscc,carton_sscc\n')}`}>Download CSV template</a></div></div>
      <label className="flex min-h-24 cursor-pointer flex-col items-center justify-center rounded border-2 border-dashed p-4 text-sm" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const next = event.dataTransfer.files[0]; if (next) { setBulkFile(next); setBulkRows([]); setBulkRequestId(''); } }}>{bulkFile ? `Selected: ${bulkFile.name}` : 'Drop CSV here or click to browse'}<input className="sr-only" type="file" accept=".csv,text/csv" onChange={(event) => { const next = event.target.files?.[0] || null; setBulkFile(next); setBulkRows([]); setBulkRequestId(''); }} /></label>
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !plantId || !lineId || !bulkFile} onClick={() => void previewBulk()}>Preview and validate</Button><Button variant="outline" disabled={busy || !plantId || !lineId || !bulkFile || !bulkRows.some((row) => row.status === 'accepted')} onClick={() => void previewBulk(bulkFile, bulkLevel, true)}>Confirm and commit accepted rows</Button><Button variant="outline" disabled={!bulkRows.length} onClick={downloadReconciliation}>Download reconciliation</Button></div>
      {!!bulkRows.length && <><p className="text-sm">Total {bulkProgress.total} · Validated {bulkProgress.validated} · Committed {bulkProgress.committed} · Failed {bulkProgress.failed} · Pending {bulkProgress.pending} · Request {bulkRequestId}</p><div className="max-h-96 overflow-auto rounded border"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">Row</th><th className="p-2">Parent</th><th className="p-2">Child</th><th className="p-2">Result</th><th className="p-2">Reason</th></tr></thead><tbody>{bulkRows.map((row) => <tr className="border-t" key={row.index}><td className="p-2">{row.index}</td><td className="p-2 font-mono">{row.parent}</td><td className="p-2 font-mono">{row.child}</td><td className="p-2">{row.status}</td><td className="p-2">{row.reason || '—'}</td></tr>)}</tbody></table></div></>}</CardContent></Card>}
    {tab === 'quantity' && <Card><CardHeader><CardTitle>Assign by quantity</CardTitle><CardDescription>Select a quantity, then confirm the exact child identifiers below.</CardDescription></CardHeader><CardContent className="space-y-4"><div className="grid gap-3 md:grid-cols-3"><div><Label>Aggregation level</Label><Select value={bulkLevel} onValueChange={(value: BulkLevel) => { setBulkLevel(value); setQuantityChildren([]); setExactCodes([]); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unit">Unit → Box</SelectItem><SelectItem value="box">Box → Carton</SelectItem><SelectItem value="carton">Carton → Pallet</SelectItem></SelectContent></Select></div><div><Label>Parent SSCC</Label><Input value={quantityParent} onChange={(event) => setQuantityParent(event.target.value)} /></div><div className="flex items-end"><Button variant="outline" disabled={busy || !quantityParent.trim()} onClick={() => void loadQuantityChildren()}>Load available children</Button></div></div>
      {bulkLevel === 'unit' && quantityChildren.length > 0 && <div className="grid gap-3 md:grid-cols-2"><div><Label>SKU</Label><Select value={quantitySku || 'all'} onValueChange={(value) => setQuantitySku(value === 'all' ? '' : value)}><SelectTrigger><SelectValue placeholder="Select SKU" /></SelectTrigger><SelectContent><SelectItem value="all">All compatible SKUs</SelectItem>{[...new Set(quantityChildren.map((item) => item.sku_code || 'Unlinked SKU'))].map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div><div><Label>Batch</Label><Select value={quantityBatch || 'all'} onValueChange={(value) => setQuantityBatch(value === 'all' ? '' : value)}><SelectTrigger><SelectValue placeholder="Select batch" /></SelectTrigger><SelectContent><SelectItem value="all">All compatible batches</SelectItem>{[...new Set(quantityChildren.filter((item) => !quantitySku || item.sku_code === quantitySku).map((item) => item.batch).filter(Boolean) as string[])].map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div></div>}
      <div className="flex items-end gap-2"><div><Label>Quantity (first N available)</Label><Input type="number" min="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></div><Button variant="outline" disabled={!quantityChildren.length || !quantity} onClick={() => setExactCodes(quantityChildren.filter((item) => (!quantitySku || item.sku_code === quantitySku) && (!quantityBatch || item.batch === quantityBatch)).slice(0, Number(quantity)).map((item) => item.code))}>Select first N</Button></div>
      {!!quantityChildren.length && <div className="max-h-64 space-y-1 overflow-auto rounded border p-3">{quantityChildren.filter((item) => (!quantitySku || item.sku_code === quantitySku) && (!quantityBatch || item.batch === quantityBatch)).map((item) => <label key={item.code} className="flex gap-2 text-sm"><input type="checkbox" checked={exactCodes.includes(item.code)} onChange={() => setExactCodes((old) => old.includes(item.code) ? old.filter((code) => code !== item.code) : [...old, item.code])} /><span className="font-mono">{item.code}</span><span className="text-gray-500">{item.sku_code} {item.gtin || ''} {item.batch || ''} {item.expiry || ''}</span></label>)}</div>}
      <p className="text-sm">Exact identifiers selected: <b>{exactCodes.length}</b></p><Button disabled={busy || !plantId || !lineId || !exactCodes.length} onClick={() => { const chosen = quantityChildren.filter((item) => exactCodes.includes(item.code)); void previewBulk(null, bulkLevel, true, chosen); }}>Confirm assignment</Button></CardContent></Card>}
    {tab === 'history' && <Card><CardHeader><CardTitle>Aggregation history</CardTitle><CardDescription>Scan sessions and committed CSV or quantity events.</CardDescription></CardHeader><CardContent className="space-y-2">{savedSessions.map((saved) => <div key={saved.id} className="flex items-center justify-between border-b py-2 text-sm"><span>{saved.parent_level} · <span className="font-mono">{saved.parent_code}</span> · {saved.status}</span><Button size="sm" variant="outline" onClick={() => { resume(saved); setTab('scan'); }}>Open</Button></div>)}{bulkHistory.map((item) => <div key={item.id} className="border-b py-2 text-sm"><b>{String(item.request_id || '').startsWith('csv:') ? 'CSV' : String(item.request_id || '').startsWith('quantity:') ? 'Quantity Assignment' : 'Scan'}</b> · {new Date(item.event_time).toLocaleString()} · Request <span className="font-mono">{item.request_id}</span> · Parent {item.payload?.['rxtrace:parentCode'] || '—'} · {item.payload?.['rxtrace:children']?.length || 0} exact child identifier(s)</div>)}{!savedSessions.length && !bulkHistory.length && <p className="text-sm">No aggregation history yet.</p>}</CardContent></Card>}
    {tab === 'scan' && (!session ? <>
      <Card><CardHeader><CardTitle>Start an aggregation session</CardTitle><CardDescription>Choose the parent container, then scan its child level. Company ownership and product compatibility are checked on the server.</CardDescription></CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div><Label>Parent level</Label><Select value={level} onValueChange={(value: Level) => setLevel(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="box">Box (scan units)</SelectItem><SelectItem value="carton">Carton (scan boxes)</SelectItem><SelectItem value="pallet">Pallet (scan cartons)</SelectItem></SelectContent></Select></div>
          <div><Label>Parent SSCC</Label><Input value={parent} onChange={(event) => setParent(event.target.value)} placeholder="Scan or enter 18 digit SSCC" /></div>
          <div><Label>Expected SKU (optional)</Label><Input value={sku} onChange={(event) => setSku(event.target.value)} /></div>
          <div><Label>Expected batch (optional)</Label><Input value={batch} onChange={(event) => setBatch(event.target.value)} /></div>
          <div><Label>Expected child count (optional)</Label><Input type="number" min="1" value={expected} onChange={(event) => setExpected(event.target.value)} /></div>
          <Button variant="outline" asChild><a href="/dashboard/code-generation/sscc">Generate or select SSCC</a></Button>
          <Button disabled={busy || !plantId || !lineId || !parent.trim()} onClick={() => void start()} className="md:col-span-2">Start session</Button>
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle>Recent sessions</CardTitle></CardHeader><CardContent className="space-y-2">{savedSessions.slice(0, 20).map((saved) => <div key={saved.id} className="flex items-center justify-between gap-3 border-b py-2"><div className="text-sm"><b>{saved.parent_level}</b> · <span className="font-mono">{saved.parent_code}</span><span className="ml-2 text-gray-500">{saved.status}</span></div><Button variant="outline" size="sm" onClick={() => resume(saved)}>Open</Button></div>)}{!savedSessions.length && <p className="text-sm text-gray-500">No sessions yet.</p>}</CardContent></Card>
    </> : <>
      <Card><CardHeader><CardTitle>{session.parent_level.toUpperCase()} · <span className="font-mono">{session.parent_code}</span></CardTitle><CardDescription>Status: {session.status} · Last activity: {session.updated_at ? new Date(session.updated_at).toLocaleString() : 'just now'} · Child level: {childLevel(session.parent_level)}</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3 rounded-md bg-muted p-3 text-sm md:grid-cols-5"><div>Expected <b>{session.expected_child_count ?? '—'}</b></div><div>Accepted <b>{accepted}</b></div><div>Rejected <b>{rejected}</b></div><div>Duplicate <b>{duplicates}</b></div><div>Missing <b>{missing ?? '—'}</b></div></div>
          <div className="flex gap-2"><Input autoFocus value={code} onChange={(event) => setCode(event.target.value)} placeholder={`Scan or enter ${childLevel(session.parent_level)} code`} onKeyDown={(event) => { if (event.key === 'Enter') void scan(); }} /><Button disabled={busy || !code.trim() || session.status !== 'open'} onClick={() => void scan()}>Record scan</Button></div>
          <div className="max-h-80 divide-y overflow-auto">{events.map((item, index) => <div key={item.id || index} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><div><span className="font-mono">{item.code}</span> · {item.scan_status}{item.detail && <span className="text-red-700"> · {item.detail}</span>}</div>{item.scan_status === 'accepted' && session.status === 'reconciled' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void deaggregate(item.code)}>Correct / remove</Button>}</div>)}</div>
          <div className="flex flex-wrap gap-2"><Button disabled={busy || session.status !== 'open'} onClick={() => void complete()}>Complete session</Button><Button variant="outline" disabled={busy || session.status !== 'open'} onClick={() => void changeState('pause')}>Pause</Button><Button variant="outline" disabled={busy || session.status !== 'paused'} onClick={() => void changeState('resume')}>Resume</Button><Button variant="outline" disabled={busy || !['open','paused'].includes(session.status)} onClick={() => void changeState('cancel')}>Cancel</Button><Button variant="outline" disabled={busy || session.status !== 'reconciled' || !events.length} onClick={() => void prepareTrustTags()}>Prepare TrustTags record</Button><Button variant="outline" disabled={busy} onClick={() => setSession(null)}>Back to sessions</Button></div>
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle>Hierarchy</CardTitle><CardDescription>Committed parent and descendants from trace search.</CardDescription></CardHeader><CardContent className="space-y-2">{traceDetails?.hierarchy ? <><div className="rounded border p-3"><b>Unit → Box → Carton → Pallet</b><div className="mt-2 space-y-2">{traceDetails.hierarchy.pallet && <div className="rounded border p-2">Pallet · <a className="font-mono underline" href={`/dashboard/search?code=${encodeURIComponent(traceDetails.hierarchy.pallet.sscc)}`}>{traceDetails.hierarchy.pallet.sscc}</a></div>}{(traceDetails.hierarchy.cartons || []).map((item: any) => <div key={item.id} className="ml-4 rounded border p-2">Carton · <a className="font-mono underline" href={`/dashboard/search?code=${encodeURIComponent(item.sscc)}`}>{item.sscc}</a></div>)}{(traceDetails.hierarchy.boxes || []).map((item: any) => <div key={item.id} className="ml-8 rounded border p-2">Box · <a className="font-mono underline" href={`/dashboard/search?code=${encodeURIComponent(item.sscc)}`}>{item.sscc}</a></div>)}{(traceDetails.hierarchy.units || []).map((item: any) => <div key={item.id} className="ml-12 rounded border p-2">Unit · <a className="font-mono underline" href={`/dashboard/search?code=${encodeURIComponent(item.serial)}`}>{item.serial}</a></div>)}</div></div><div className="text-sm">SKU {traceDetails.product?.sku_code || '—'} · GTIN {traceDetails.product?.gtin || '—'} · Batch {traceDetails.product?.batch || '—'} · Expiry {traceDetails.product?.expiry || '—'}</div></> : <div className="rounded border p-3">{session.parent_level} · <a className="font-mono underline" href={`/dashboard/search?code=${encodeURIComponent(session.parent_code)}`}>{session.parent_code}</a>{events.filter((item) => item.scan_status === 'accepted').map((item) => <div key={item.id || item.code} className="ml-4 mt-2">{childLevel(session.parent_level)} · {item.code}</div>)}</div>}</CardContent></Card>
    </>)}
  </div>;
}
