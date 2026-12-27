'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Level = 'box' | 'carton' | 'pallet';
type Session = { id: string; company_id?: string; parent_level: Level; parent_code: string; status: string; expected_child_count?: number | null; expected_sku_code?: string | null; updated_at?: string };
type Scan = { id?: string; code: string; packaging_level: string; scan_status: string; detail?: string | null; scanned_at?: string };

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
  const [code, setCode] = useState('');
  const [events, setEvents] = useState<Scan[]>([]);
  const [traceDetails, setTraceDetails] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pendingRequestIds = useRef(new Map<string, string>());

  const accepted = useMemo(() => events.filter((event) => event.scan_status === 'accepted').length, [events]);
  const rejected = useMemo(() => events.filter((event) => !['accepted', 'duplicate'].includes(event.scan_status)).length, [events]);
  const duplicates = useMemo(() => events.filter((event) => event.scan_status === 'duplicate').length, [events]);
  const missing = session?.expected_child_count == null ? null : Math.max(0, session.expected_child_count - accepted);

  useEffect(() => {
    void fetch('/api/aggregation/sessions', { cache: 'no-store' }).then((response) => response.json()).then((out) => setSavedSessions(out.items || [])).catch(() => undefined);
  }, []);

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
      const key = `session-start:${level}:${parent.trim()}:${sku.trim()}:${batch.trim()}:${expected}`;
      const out = await request('/api/aggregation/sessions', { request_id: requestIdFor(key), parent_level: level, parent_code: parent.trim(), expected_sku_code: sku.trim() || null, expected_batch: batch.trim() || null, expected_child_count: expected ? Number(expected) : null });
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
      const out = await request('/api/aggregation/deaggregate', { parent_level: childLevel(session.parent_level), parent_code: session.parent_code, child_codes: [childCode], reason, request_id: requestIdFor(key) });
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

  return <div className="mx-auto max-w-5xl space-y-6">
    <div><h1 className="text-3xl font-semibold">Physical Aggregation</h1><p className="mt-1 text-sm text-gray-600">Build and audit Unit → Box → Carton → Pallet relationships.</p></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    {!session ? <>
      <Card><CardHeader><CardTitle>Start an aggregation session</CardTitle><CardDescription>Choose the parent container, then scan its child level. Company ownership and product compatibility are checked on the server.</CardDescription></CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div><Label>Parent level</Label><Select value={level} onValueChange={(value: Level) => setLevel(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="box">Box (scan units)</SelectItem><SelectItem value="carton">Carton (scan boxes)</SelectItem><SelectItem value="pallet">Pallet (scan cartons)</SelectItem></SelectContent></Select></div>
          <div><Label>Parent SSCC</Label><Input value={parent} onChange={(event) => setParent(event.target.value)} placeholder="Scan or enter 18 digit SSCC" /></div>
          <div><Label>Expected SKU (optional)</Label><Input value={sku} onChange={(event) => setSku(event.target.value)} /></div>
          <div><Label>Expected batch (optional)</Label><Input value={batch} onChange={(event) => setBatch(event.target.value)} /></div>
          <div><Label>Expected child count (optional)</Label><Input type="number" min="1" value={expected} onChange={(event) => setExpected(event.target.value)} /></div>
          <Button variant="outline" asChild><a href="/dashboard/code-generation/sscc">Generate or select SSCC</a></Button>
          <Button disabled={busy || !parent.trim()} onClick={() => void start()} className="md:col-span-2">Start session</Button>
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
    </>}
  </div>;
}
