'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { listEvents, getSnapshot, saveEvent, saveSnapshot, setActiveSession, updateEvent } from '@/lib/offline/store';
import { expectedChildLevel, isValidSscc, summarizeOfflineEvents, validateOfflineChild, type OfflineEvent, type OfflineLevel, type OfflineSession, type OfflineSnapshot } from '@/lib/offline/packline';
import { eligibleForSync, syncRequestEvent } from '@/lib/offline/sync';

function csvEscape(value: unknown) { return `"${String(value ?? '').replace(/"/g, '""')}"`; }

export default function OfflinePackLinePage() {
  const [online, setOnline] = useState(true);
  const [snapshot, setSnapshot] = useState<OfflineSnapshot | null>(null);
  const [events, setEvents] = useState<OfflineEvent[]>([]);
  const [session, setSession] = useState<OfflineSession | null>(null);
  const [level, setLevel] = useState<'box' | 'carton' | 'pallet'>('box');
  const [parentCode, setParentCode] = useState('');
  const [selectedMasterId, setSelectedMasterId] = useState('');
  const [expectedSkuCode, setExpectedSkuCode] = useState('');
  const [expectedBatch, setExpectedBatch] = useState('');
  const [expectedCount, setExpectedCount] = useState('');
  const [plantId, setPlantId] = useState('');
  const [shipmentId, setShipmentId] = useState('');
  const [scanCode, setScanCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [offlineMode, setOfflineMode] = useState(false);
  const status = useMemo(() => summarizeOfflineEvents(events), [events]);

  const refreshEvents = useCallback(async (companyId: string) => setEvents(await listEvents(companyId)), []);
  const refreshCache = useCallback(async () => {
    const response = await fetch('/api/offline/bootstrap', { cache: 'no-store' });
    const out = await response.json();
    if (!response.ok || !out.snapshot) throw new Error(out.error || 'Offline cache could not be refreshed.');
    const previous = await getSnapshot(out.snapshot.company_id);
    const next = { ...out.snapshot, active_session: previous?.active_session || null, local_device_id: previous?.local_device_id || crypto.randomUUID() } as OfflineSnapshot;
    await saveSnapshot(next);
    sessionStorage.setItem('rxtrace-offline-company-scope', next.company_id);
    setSnapshot(next);
    await refreshEvents(next.company_id);
  }, [refreshEvents]);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/rxtrace-offline-sw.js').then(async (registration) => {
      await navigator.serviceWorker.ready;
      const urls = [location.pathname, ...performance.getEntriesByType('resource').map((entry) => entry.name).filter((value) => value.startsWith(location.origin + '/_next/static/'))];
      (navigator.serviceWorker.controller || registration.active)?.postMessage({ type: 'CACHE_URLS', urls });
    }).catch(() => undefined);
    void (async () => {
      try {
        if (navigator.onLine) {
          try { await refreshCache(); return; }
          catch (error) { setMessage(error instanceof Error ? error.message : 'Company cache could not be authenticated.'); return; }
        }
        const companyId = sessionStorage.getItem('rxtrace-offline-company-scope');
        const cached = companyId ? await getSnapshot(companyId) : undefined;
        if (!cached) { setMessage('Connect once and open this page to cache your company pack-line data.'); return; }
        setSnapshot(cached);
        setSession(cached.active_session || null);
        await refreshEvents(cached.company_id);
      } finally { setLoading(false); }
    })().catch((error) => setMessage(error instanceof Error ? error.message : 'Offline storage could not be opened.'));
    return () => { window.removeEventListener('online', updateOnline); window.removeEventListener('offline', updateOnline); };
  }, [refreshCache, refreshEvents]);

  useEffect(() => {
    if (online && status.pending > 0 && offlineMode) void syncEvents(events.filter((event) => event.sync_status === 'pending'));
    // Online restoration should drain the durable local queue once; event state is refreshed after each response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  async function addEvent(input: Omit<OfflineEvent, 'event_id' | 'company_id' | 'user_id' | 'device_id' | 'occurred_at' | 'sync_status' | 'retry_count' | 'error_message' | 'server_request_id' | 'server_response'>, syncStatus: OfflineEvent['sync_status'] = 'pending', errorMessage: string | null = null) {
    if (!snapshot) throw new Error('Company cache is not available.');
    const event: OfflineEvent = {
      ...input, event_id: crypto.randomUUID(), company_id: snapshot.company_id, user_id: snapshot.user_id, device_id: snapshot.local_device_id || null, occurred_at: new Date().toISOString(),
      sync_status: syncStatus, retry_count: 0, error_message: errorMessage, server_request_id: null, server_response: null,
    };
    await saveEvent(event);
    await refreshEvents(snapshot.company_id);
    return event;
  }

  async function startSession() {
    if (!snapshot || busy) return;
    setBusy(true);
    try {
      const code = parentCode.trim();
      if (!isValidSscc(code)) { setMessage('Enter a valid 18-digit SSCC with a correct check digit.'); return; }
      const allowedParents = level === 'box' ? snapshot.boxes : level === 'carton' ? snapshot.cartons : snapshot.pallets;
      const parent = allowedParents.find((item) => item.sscc === code);
      if (!parent) { setMessage('Parent SSCC is not present in the cached company data. Refresh the cache while online.'); return; }
      if (expectedSkuCode && snapshot.skus.find((sku) => sku.id === parent.sku_id)?.sku_code !== expectedSkuCode) { setMessage('Parent SSCC does not match the selected SKU.'); return; }
      const localSession: OfflineSession = {
        id: crypto.randomUUID(), parent_level: level, parent_code: code, expected_batch: expectedBatch.trim() || null,
        expected_sku_code: expectedSkuCode || null,
        expected_child_count: expectedCount ? Number(expectedCount) : null, plant_id: plantId || null, status: 'open', created_at: new Date().toISOString(),
      };
      await addEvent({ local_session_id: localSession.id, type: 'aggregation_session_start', entity_id: code, code, packaging_level: level, sku_code: localSession.expected_sku_code, batch: localSession.expected_batch, gtin: null, plant_id: localSession.plant_id, payload: { parent_level: level, parent_code: code, expected_sku_code: localSession.expected_sku_code, expected_batch: localSession.expected_batch, expected_child_count: localSession.expected_child_count } });
      await setActiveSession(snapshot.company_id, localSession);
      setSession(localSession); setOfflineMode(true); setMessage(online ? 'Local pack-line session is ready. Sync it when you are ready.' : 'Offline session started. Scans will stay on this device until sync.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save local session.'); }
    finally { setBusy(false); }
  }

  async function recordScan() {
    if (!snapshot || !session || !scanCode.trim() || busy) return;
    setBusy(true);
    try {
    const sessionEvents = events.filter((event) => event.local_session_id === session.id && event.type === 'aggregation_scan');
    const acceptedCodes = new Set(sessionEvents.filter((event) => event.sync_status !== 'conflict' || Boolean((event.server_response as any)?.accepted)).map((event) => String(event.code)));
    const pendingCodes = new Set(sessionEvents.filter((event) => event.sync_status === 'pending').map((event) => String(event.code)));
    const validation = validateOfflineChild({ snapshot, parentLevel: session.parent_level, code: scanCode, expectedBatch: session.expected_batch, expectedSkuCode: session.expected_sku_code, acceptedCodes, pendingCodes });
    if (!validation.ok) {
      await addEvent({ local_session_id: session.id, type: 'aggregation_scan', entity_id: scanCode.trim(), code: scanCode.trim(), packaging_level: expectedChildLevel(session.parent_level), sku_code: null, batch: session.expected_batch, gtin: null, plant_id: session.plant_id, payload: { code: scanCode.trim(), packaging_level: expectedChildLevel(session.parent_level), local_validation: validation.reason } }, 'conflict', validation.reason);
      setMessage(validation.reason); setScanCode(''); return;
    }
      await addEvent({ local_session_id: session.id, type: 'aggregation_scan', entity_id: validation.code, code: validation.code, packaging_level: validation.level, sku_code: session.expected_sku_code, batch: validation.batch, gtin: validation.gtin, plant_id: session.plant_id, payload: { code: validation.code, packaging_level: validation.level, batch: validation.batch, expected_sku_code: session.expected_sku_code } });
      setMessage(`Accepted locally: ${validation.level} ${validation.code}.`); setScanCode('');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save scan locally.'); }
    finally { setBusy(false); }
  }

  async function syncEvents(candidateEvents: OfflineEvent[]) {
    if (!snapshot || !navigator.onLine || busy) return;
    const queue = candidateEvents.some((event) => event.sync_status === 'conflict') && candidateEvents.length === 1
      ? [...candidateEvents].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
      : eligibleForSync(candidateEvents);
    if (!queue.length) { setMessage('There are no pending events to sync.'); return; }
    setBusy(true); setMessage('Syncing offline events in order…');
    try {
      for (let i = 0; i < queue.length; i += 50) {
        const batch = queue.slice(i, i + 50);
        const response = await fetch('/api/offline/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: batch.map(syncRequestEvent) }) });
        const out = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(out.items)) throw new Error(out.error || 'Sync request failed. Events remain saved for retry.');
        for (const item of out.items) {
          const event = batch.find((row) => row.event_id === item.event_id);
          if (!event) continue;
          await updateEvent(event.event_id, { sync_status: item.status === 'synced' ? 'synced' : item.status === 'conflict' ? 'conflict' : 'failed', error_message: item.error || item.response?.error || null, server_request_id: item.event_id, server_response: item.response || null });
        }
        await refreshEvents(snapshot.company_id);
      }
      setMessage('Sync finished. Server outcomes are saved with each local event.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Sync failed; events remain saved locally.'); }
    finally { setBusy(false); if (snapshot) await refreshEvents(snapshot.company_id); }
  }

  async function completeSession() {
    if (!snapshot || !session || busy) return;
    setBusy(true);
    try {
      await addEvent({ local_session_id: session.id, type: 'aggregation_session_complete', entity_id: session.parent_code, code: session.parent_code, packaging_level: session.parent_level, sku_code: null, batch: session.expected_batch, gtin: null, plant_id: session.plant_id, payload: {} });
      const completed = { ...session, status: 'reconciled' as const };
      setSession(completed); await setActiveSession(snapshot.company_id, null);
      setMessage('Close event queued. Sync to commit this aggregation on the server.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not close this local session.'); }
    finally { setBusy(false); }
  }

  async function queueShipmentTransition(transition: 'dispatch' | 'receive') {
    if (!snapshot || !shipmentId || busy) return;
    setBusy(true);
    try {
    const shipment = snapshot.shipments?.find((item) => item.id === shipmentId);
    if (!shipment) { setMessage('Shipment is not in the cached company data.'); return; }
    const priorLocal = events.some((event) => event.type === 'shipment_transition' && event.entity_id === shipment.id && ['pending', 'failed'].includes(event.sync_status));
    if (priorLocal) { setMessage('A shipment transition is already pending. Sync it before queuing another.'); return; }
    if ((transition === 'dispatch' && shipment.status !== 'draft') || (transition === 'receive' && shipment.status !== 'dispatched')) {
      setMessage(`Cached shipment status is ${shipment.status}; refresh or sync before queuing ${transition}.`); return;
    }
      await addEvent({ local_session_id: null, type: 'shipment_transition', entity_id: shipment.id, code: null, packaging_level: null, sku_code: null, batch: null, gtin: null, plant_id: shipment.plant_id, payload: { shipment_id: shipment.id, transition } });
      setMessage(`Shipment ${transition} event queued with a stable request ID.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not queue shipment event.'); }
    finally { setBusy(false); }
  }

  function exportEvents() {
    const headers = ['event_id', 'type', 'entity_id', 'code', 'packaging_level', 'batch', 'occurred_at', 'sync_status', 'retry_count', 'error_message', 'server_request_id'];
    const rows = events.map((event) => [event.event_id, event.type, event.entity_id, event.code, event.packaging_level, event.batch, event.occurred_at, event.sync_status, event.retry_count, event.error_message, event.server_request_id]);
    const blob = new Blob([[headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'rxtrace-offline-events.csv'; anchor.click(); URL.revokeObjectURL(url);
  }

  const activeScans = session ? events.filter((event) => event.local_session_id === session.id && event.type === 'aggregation_scan') : [];
  const childLevel = session ? expectedChildLevel(session.parent_level) : null;
  const childCount = activeScans.filter((event) => event.sync_status === 'pending' || Boolean((event.server_response as any)?.accepted)).length;
  const levelCounts = session ? {
    unit: activeScans.filter((event) => event.packaging_level === 'unit' && (event.sync_status === 'pending' || Boolean((event.server_response as any)?.accepted))).length,
    box: session.parent_level === 'box' ? 1 : session.parent_level === 'carton' ? childCount : 0,
    carton: session.parent_level === 'carton' ? 1 : session.parent_level === 'pallet' ? childCount : 0,
    pallet: session.parent_level === 'pallet' ? 1 : 0,
  } : { unit: 0, box: 0, carton: 0, pallet: 0 };

  return <main className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-3xl font-semibold">Offline Pack-Line</h1><p className="mt-1 text-sm text-gray-600">Scan from cached company data and synchronize with stable event IDs when connected.</p></div><div className={`rounded-full border px-3 py-1 text-sm font-medium ${online ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-amber-300 bg-amber-50 text-amber-900'}`} role="status">{online ? 'Online' : 'Offline'}</div></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <div className="flex flex-wrap gap-2"><Button disabled={!snapshot || busy} onClick={() => setOfflineMode(true)}>{offlineMode ? 'Pack-line mode active' : 'Enter pack-line mode'}</Button><Button variant="outline" disabled={!online || busy} onClick={() => void refreshCache()}>Refresh cached data</Button><Button variant="outline" disabled={!online || busy || !status.pending && !status.failed} onClick={() => void syncEvents(events)}>Sync now ({status.pending + status.failed})</Button><Button variant="outline" disabled={!events.length} onClick={exportEvents}>Export pending/events CSV</Button><Button variant="ghost" asChild><Link href="/dashboard">Back to dashboard</Link></Button></div>
    {snapshot && <Alert><AlertDescription>Company cache: {snapshot.company_id} · refreshed {new Date(snapshot.cached_at).toLocaleString()} · {snapshot.unit_sku_master.length} SKU/batch records · {snapshot.units.length} unit serials · {snapshot.boxes.length + snapshot.cartons.length + snapshot.pallets.length} SSCCs.</AlertDescription></Alert>}
    {snapshot?.truncated && <Alert className="border-amber-300 bg-amber-50"><AlertDescription>Some company data exceeds offline cache limits. Only listed cached codes can be scanned; verify that this line’s inventory is included before disconnecting.</AlertDescription></Alert>}
    {!snapshot ? <Card><CardHeader><CardTitle>{loading ? 'Loading offline cache…' : 'Offline data not ready'}</CardTitle><CardDescription>{loading ? 'Checking the authenticated company cache.' : 'While online, authenticate and refresh cached company data once. Only company-scoped operational data is stored; credentials are never cached.'}</CardDescription></CardHeader></Card> : <>
      <div className="grid gap-3 sm:grid-cols-4"><Card><CardContent className="p-4"><div className="text-sm text-gray-500">Pending sync</div><div className="text-2xl font-semibold">{status.pending}</div></CardContent></Card><Card><CardContent className="p-4"><div className="text-sm text-gray-500">Synced</div><div className="text-2xl font-semibold">{status.synced}</div></CardContent></Card><Card><CardContent className="p-4"><div className="text-sm text-gray-500">Failed</div><div className="text-2xl font-semibold">{status.failed}</div></CardContent></Card><Card><CardContent className="p-4"><div className="text-sm text-gray-500">Conflicts</div><div className="text-2xl font-semibold">{status.conflict}</div></CardContent></Card></div>
      {!session ? <Card>
        <CardHeader><CardTitle>Start an offline aggregation session</CardTitle><CardDescription>The session and event IDs are durable in IndexedDB and retain order across refreshes.</CardDescription></CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div><Label htmlFor="offline-level">Parent level</Label><select id="offline-level" className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={level} onChange={(event) => setLevel(event.target.value as typeof level)}><option value="box">Box (scan units)</option><option value="carton">Carton (scan boxes)</option><option value="pallet">Pallet (scan cartons)</option></select></div>
          <div><Label htmlFor="offline-parent">Parent SSCC</Label><Input id="offline-parent" value={parentCode} onChange={(event) => setParentCode(event.target.value)} placeholder="18-digit SSCC" /></div>
          <div><Label htmlFor="offline-batch">SKU and batch (optional)</Label><select id="offline-batch" className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={selectedMasterId} onChange={(event) => { const selected = snapshot.unit_sku_master.find((row) => row.id === event.target.value); setSelectedMasterId(event.target.value); setExpectedSkuCode(selected?.sku_code || ''); setExpectedBatch(selected?.batch || ''); }}><option value="">Any cached product or batch</option>{snapshot.unit_sku_master.map((row) => <option key={row.id} value={row.id}>{row.sku_code} · {row.batch} · GTIN {row.gtin || 'none'} · Exp {row.expiry}</option>)}</select></div>
          <div><Label htmlFor="offline-count">Expected child count (optional)</Label><Input id="offline-count" type="number" min="0" value={expectedCount} onChange={(event) => setExpectedCount(event.target.value)} /></div>
          <div><Label htmlFor="offline-plant">Plant</Label><select id="offline-plant" className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={plantId} onChange={(event) => setPlantId(event.target.value)}><option value="">No plant</option>{snapshot.plants.map((plant) => <option key={plant.id} value={plant.id}>{plant.name}</option>)}</select></div>
          <Button disabled={!offlineMode || busy} onClick={() => void startSession()} className="self-end">Start local session</Button>
        </CardContent>
      </Card> : <Card>
        <CardHeader><CardTitle>{session.parent_level.toUpperCase()} · {session.parent_code}</CardTitle><CardDescription>{session.status} · expected child {childLevel} · {session.expected_sku_code ? `${session.expected_sku_code} · ` : ''}{session.expected_batch ? `batch ${session.expected_batch} · ` : ''}{childCount} scanned child code(s)</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{Object.entries(levelCounts).map(([name, count]) => <div key={name} className="rounded-md border p-3"><div className="text-xs uppercase text-gray-500">{name}</div><div className="text-xl font-semibold">{count}</div></div>)}</div>
          <div className="flex gap-2"><Input autoFocus value={scanCode} onChange={(event) => setScanCode(event.target.value)} placeholder={`Scan or enter ${childLevel} code`} onKeyDown={(event) => { if (event.key === 'Enter') void recordScan(); }} /><Button disabled={busy || session.status !== 'open' || !scanCode.trim()} onClick={() => void recordScan()}>Record scan</Button></div>
          <div className="flex gap-2"><Button disabled={busy || session.status !== 'open' || childCount === 0} onClick={() => void completeSession()}>Close and queue reconciliation</Button><Button variant="outline" disabled={busy || status.pending === 0} onClick={() => void syncEvents(events)}>Sync this session</Button>{session.status === 'reconciled' && <Button variant="ghost" disabled={busy} onClick={() => setSession(null)}>Start another session</Button>}</div>
          <p className="text-xs text-gray-500">Server parent-child mapping is committed only after ordered event sync and the close event.</p>
        </CardContent>
      </Card>}
      {snapshot.shipments?.length ? <Card><CardHeader><CardTitle>Queue shipment event</CardTitle><CardDescription>Shipment transitions are held locally and rechecked against current server state during sync.</CardDescription></CardHeader><CardContent className="flex flex-wrap items-end gap-3"><div className="min-w-64 flex-1"><Label htmlFor="offline-shipment">Shipment</Label><select id="offline-shipment" className="mt-1 w-full rounded-md border bg-background px-3 py-2" value={shipmentId} onChange={(event) => setShipmentId(event.target.value)}><option value="">Select shipment</option>{snapshot.shipments.map((shipment) => <option key={shipment.id} value={shipment.id}>{shipment.shipment_number} · {shipment.status}</option>)}</select></div><Button variant="outline" disabled={!shipmentId} onClick={() => void queueShipmentTransition('dispatch')}>Queue dispatch</Button><Button variant="outline" disabled={!shipmentId} onClick={() => void queueShipmentTransition('receive')}>Queue receipt</Button></CardContent></Card> : null}
      <Card><CardHeader><CardTitle>Event history and conflicts</CardTitle><CardDescription>Failed and conflicting records remain on this device. Retry sends the same event ID and payload.</CardDescription></CardHeader><CardContent className="max-h-[28rem] space-y-2 overflow-auto">{events.slice().reverse().map((event) => <div key={event.event_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm"><div className="min-w-0"><div className="font-medium">{event.type} · <span className="font-mono">{event.code || event.entity_id || event.event_id}</span></div><div className="text-gray-500">{event.sync_status} · {new Date(event.occurred_at).toLocaleString()}{event.error_message ? ` · ${event.error_message}` : ''}</div></div>{(event.sync_status === 'failed' || event.sync_status === 'conflict') && online && <Button size="sm" variant="outline" disabled={busy} onClick={() => void syncEvents([event])}>Check/retry same event</Button>}</div>)}{!events.length && <p className="text-sm text-gray-500">No offline events recorded.</p>}</CardContent></Card>
    </>}
  </main>;
}
