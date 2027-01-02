'use client';

import Papa from 'papaparse';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { validateReceivedSerialRows, type ReceivedSerialRow } from '@/lib/phase1/uiWorkflows';
import { validateGTIN } from '@/lib/gs1/gtin';
import { classifyReceiveAttempt, nextReceiveRequestId, receiveErrorMessage } from '@/lib/erp/receiveAttempt';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';
import { parseExternalSerialImportCsv, serializeExternalSerialImportTemplate } from '@/lib/serialization/csv';

type Sku = { id: string; sku_code: string; gtin: string | null; batch: string; expiry: string; mfd?: string | null; mrp?: string | number | null };
type SaveAttempt = { id: string; payload: { rows: ReceivedSerialRow[]; plant_id: string; production_line_id: string; compliance_profile: string; country_code: string | null; provider_key: string; product_registration?: string | null } };
type ImportHistoryRow = { id: string; created_at: string; sku: string; batch: string; plant_line: string; plant_id: string | null; production_line_id: string | null; accepted_quantity: number; label_status: string; print_status: string; shipment_status: string; accepted_serials: string[]; duplicate_count: number; rejected_count: number; linkable_legacy: boolean; linked: boolean; can_archive: boolean; can_restore: boolean; archived_at: string | null; restored_at: string | null };

export default function ReceiveFromTrustTagsPage() {
  const { plantId, lineId, plants, lines, loading: scopeLoading, error: scopeError } = useOperationalContext();
  const [skus, setSkus] = useState<Sku[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [profile, setProfile] = useState('universal-gs1');
  const [provider, setProvider] = useState('csv');
  const [kenyaConfiguration, setKenyaConfiguration] = useState<any>(null);
  const [trustTagsIntegration, setTrustTagsIntegration] = useState<any>(null);
  const [productRegistration, setProductRegistration] = useState('');
  const [rows, setRows] = useState<ReceivedSerialRow[]>([]);
  const [rejected, setRejected] = useState<Array<{ row: ReceivedSerialRow; reason: string }>>([]);
  const [expectedQuantity, setExpectedQuantity] = useState('');
  const [importSummary, setImportSummary] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState<{ id: string; status: string; at: string } | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [pendingAttempt, setPendingAttempt] = useState<SaveAttempt | null>(null);
  const [linkingLegacy, setLinkingLegacy] = useState(false);
  const [latestImportSessionId, setLatestImportSessionId] = useState('');
  const [history, setHistory] = useState<ImportHistoryRow[]>([]);
  const historyOffset = useRef(0);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [canPrintHistory, setCanPrintHistory] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [historyDetailsId, setHistoryDetailsId] = useState('');
  const [historyActionId, setHistoryActionId] = useState('');
  const selected = useMemo(() => skus.find((item) => item.id === selectedId), [skus, selectedId]);

  const loadHistory = useCallback(async (append = false) => {
    setHistoryLoading(true);
    try {
      const offset = append ? historyOffset.current : 0;
      const params = new URLSearchParams({ offset: String(offset) });
      if (showArchived) params.set('archived', 'true');
      const response = await fetch(`/api/erp/imports?${params}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Could not load ERP import history.');
      setHistory((current) => append ? [...current, ...(data.items || [])] : data.items || []);
      historyOffset.current = Number(data.next_offset) || 0;
      setHasMoreHistory(Boolean(data.has_more));
      setCanPrintHistory(Boolean(data.can_print));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not load ERP import history.'); }
    finally { setHistoryLoading(false); }
  }, [showArchived]);

  useEffect(() => { fetch('/api/skus?scope=unit_master', { cache: 'no-store' }).then((r) => r.json()).then((out) => { const items = out.items || []; setSkus(items); if (items[0]) setSelectedId(items[0].id); }).catch(() => setMessage('Could not load products.')); }, []);
  useEffect(() => { fetch('/api/integrations/regulatory', { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body?.error || 'Configuration unavailable'); return body; }).then((body) => {
    const configured = (body.profiles || []).find((item: any) => item.country_code === 'KE' && item.profile_key === 'kenya-configurable-v1' && item.enabled);
    setKenyaConfiguration(configured || null);
    setTrustTagsIntegration((body.integrations || []).find((item: any) => item.provider_key === 'trusttags') || null);
    if (configured?.config?.identifiers?.productRegistration) setProductRegistration(String(configured.config.identifiers.productRegistration));
  }).catch(() => { setKenyaConfiguration(null); setTrustTagsIntegration(null); }); }, []);
  useEffect(() => { void loadHistory(); }, [loadHistory]);

  function validate(input: ReceivedSerialRow[]) {
    setRequestId(null);
    if (!selected) { setMessage('Select a product and batch before importing serials.'); return; }
    if (scopeLoading || !plantId || !lineId) { setMessage(scopeError || 'Select an authorized plant and production line before importing serials.'); return; }
    const mrp = Number(selected.mrp);
    if (profile === 'kenya-configurable-v1' && (!selected.sku_code.trim() || !selected.gtin || !validateGTIN(selected.gtin).valid || !selected.batch.trim() || !selected.expiry || !selected.mfd || selected.mrp == null || !Number.isFinite(mrp) || mrp < 0)) {
      setRows([]); setRejected(input.map((row) => ({ row, reason: 'The selected SKU Master record must contain SKU, valid GTIN, batch, manufacturing date, expiry, and MRP' }))); setImportSummary(null);
      setMessage('The selected SKU Master record is missing required SKU, GTIN, batch, manufacturing date, expiry, or MRP. Correct the master record before importing.'); return;
    }
    const result = validateReceivedSerialRows(input, { skuCode: selected.sku_code, batch: selected.batch, gtin: selected.gtin });
    setRows(result.accepted); setRejected(result.rejected); setImportSummary(null);
    const quantityMismatch = expectedQuantity && Number(expectedQuantity) !== result.accepted.length;
    setMessage(`${result.accepted.length} accepted, ${result.rejected.length} rejected, ${result.rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} duplicate${quantityMismatch ? `; expected ${expectedQuantity} accepted serials` : ''}.`);
  }

  async function importCsv(file: File) {
    try {
      const result = parseExternalSerialImportCsv(await file.text());
      if (result.errors.length) { setMessage(result.errors[0] || 'CSV could not be parsed.'); return; }
      if (!result.fields.includes('serial_number')) { setRows([]); setRejected([]); setMessage('CSV must include the required serial_number column.'); return; }
      validate(result.rows as ReceivedSerialRow[]);
    } catch {
      setMessage('CSV could not be parsed.');
    }
  }

  async function saveAccepted() {
    if (!selected || !rows.length) return;
    if (expectedQuantity && Number(expectedQuantity) !== rows.length) { setMessage(`Quantity mismatch: expected ${expectedQuantity} accepted serials, found ${rows.length}. Correct the quantity or CSV before saving.`); return; }
    setBusy(true); setMessage('');
    const attempt = pendingAttempt || {
      id: nextReceiveRequestId(requestId, crypto.randomUUID()),
      payload: { rows: rows.map((row) => ({ ...row, unit_sku_master_id: selected.id })), plant_id: plantId, production_line_id: lineId, compliance_profile: profile, country_code: profile === 'kenya-configurable-v1' ? 'KE' : null, provider_key: provider, product_registration: productRegistration.trim() || null },
    };
    const activeRequestId = attempt.id;
    setPendingAttempt(attempt);
    setRequestId(activeRequestId);
    setRequest({ id: activeRequestId, status: 'processing', at: new Date().toISOString() });
    try {
      const response = await fetch('/api/erp/ingest/unit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': activeRequestId }, body: JSON.stringify(attempt.payload) });
      let data: any = null;
      let parsed = true;
      try { data = await response.json(); } catch { parsed = false; }
      const state = classifyReceiveAttempt(response.status, data, parsed);
      if (!response.ok) {
        const error = receiveErrorMessage(data, 'Could not save serials.');
        setRequest({ id: activeRequestId, status: state, at: new Date().toISOString() });
        if (state === 'failed') {
          setPendingAttempt(null);
          setRequestId(null);
          const imported = Number(data?.results?.imported || 0);
          setImportSummary(data?.results || null);
          if (typeof data?.import_session_id === 'string' && imported > 0) {
            setLatestImportSessionId(data.import_session_id);
            void loadHistory();
          }
          setMessage(imported > 0
            ? `Confirmed partial failure: ${imported} serials were saved; ${error} Any remaining serials can be retried with a new request ID.`
            : `Confirmed failure: ${error} Correct the issue, then submit again with a new request ID.`);
        } else if (state === 'processing') {
          setMessage(`Processing: ${error} Retry with the same request ID.`);
        } else {
          setMessage(`Response uncertain: ${error} Retry with the same request ID and original rows.`);
        }
        return;
      }
      if (!parsed) {
        setRequest({ id: activeRequestId, status: 'uncertain', at: new Date().toISOString() });
        setMessage('Response uncertain: the server response could not be read. Retry with the same request ID and original rows.');
        return;
      }
      setImportSummary(data?.results || null);
      if (typeof data?.import_session_id === 'string' && Number(data?.results?.imported || 0) > 0) setLatestImportSessionId(data.import_session_id);
      setRequest({ id: activeRequestId, status: 'completed', at: new Date().toISOString() });
      setPendingAttempt(null);
      setRequestId(null);
      setMessage(`Serial receipt saved. Accepted ${data?.results?.imported ?? rows.length}; duplicate ${data?.results?.duplicates ?? 0}; rejected ${data?.results?.invalid ?? 0}.`);
      void loadHistory();
    } catch (error) {
      setRequest({ id: activeRequestId, status: 'uncertain', at: new Date().toISOString() });
      setMessage(`Response uncertain: ${receiveErrorMessage(error, 'Could not confirm whether serials were saved.')} Retry with the same request ID and original rows.`);
    }
    finally { setBusy(false); }
  }

  async function linkVerifiedLegacyImport(sessionId: string) {
    if (!plantId || !lineId) { setMessage('Select an authorized plant and production line from the work area selector before linking.'); return; }
    setLinkingLegacy(true); setMessage('');
    try {
      const response = await fetch(`/api/erp/imports/${encodeURIComponent(sessionId)}/link`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ plant_id: plantId, production_line_id: lineId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Could not link the verified ERP import.');
      setMessage(`${data.duplicate ? 'Import was already linked.' : 'Verified import linked.'} ${data.linked_count || 0} original serials are available in Print Center and scanner workflows.`);
      await loadHistory();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not link the verified ERP import.'); }
    finally { setLinkingLegacy(false); }
  }

  async function setImportArchiveState(item: ImportHistoryRow, action: 'archive' | 'restore') {
    setHistoryActionId(item.id); setMessage('');
    try {
      const response = await fetch(`/api/erp/imports/${encodeURIComponent(item.id)}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || `Could not ${action} import.`);
      setMessage(action === 'archive' ? 'Import archived. Its serials, shipment links, operations, and audit history remain available.' : 'Import restored to the active history.');
      await loadHistory();
    } catch (error) { setMessage(error instanceof Error ? error.message : `Could not ${action} import.`); }
    finally { setHistoryActionId(''); }
  }

  function download() {
    const accepted = rows.map((row) => ({ serial: String(row.serial_number ?? row.serial), status: 'accepted', reason: '' }));
    const rejectedRows = rejected.map((item) => ({ serial: String(item.row.serial_number ?? item.row.serial ?? ''), status: item.reason.toLowerCase().includes('duplicate') ? 'duplicate' : 'rejected', reason: item.reason }));
    const serverRows = importSummary?.row_results || [];
    const csv = Papa.unparse(serverRows.length ? serverRows : [...accepted, ...rejectedRows]); const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const link = document.createElement('a'); link.href = url; link.download = 'trusttags-reconciliation.csv'; link.click(); URL.revokeObjectURL(url);
  }

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([serializeExternalSerialImportTemplate()], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'rxtrace-external-serial-import-template.csv'; link.click(); URL.revokeObjectURL(url);
  }

  const providerState = !trustTagsIntegration
    ? 'TrustTags live integration is not configured. CSV import works independently.'
    : !trustTagsIntegration.enabled
      ? 'TrustTags integration is disabled. CSV import works independently.'
      : !trustTagsIntegration.protocol_confirmed
        ? 'TrustTags is configured, but its provider protocol is unconfirmed; provider payload approval is not verified.'
        : 'TrustTags integration is configured. Provider acceptance is not verified by this import screen.';

  return <div className="mx-auto max-w-5xl space-y-6">
    <div className="flex items-start justify-between gap-3"><div><h1 className="text-3xl font-semibold">Receive External Serials</h1><p className="mt-1 text-sm text-gray-600">Validate externally supplied serials against the selected SKU Master and save through the unit label workflow.</p></div><Button variant="outline" asChild><Link href="/dashboard/code-generation/unit">Back to Unit generation</Link></Button></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Alert className={provider === 'trusttags' ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}><AlertDescription>{provider === 'trusttags' ? providerState : 'CSV import is provider independent. No provider approval is implied by successful validation.'}</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Source and product</CardTitle><CardDescription>Optional CSV SKU, GTIN and batch fields are checked against this selected SKU Master. MFD, expiry and MRP are resolved from the master.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-2"><div><Label>Code profile</Label><Select disabled={Boolean(pendingAttempt)} value={profile} onValueChange={(value: string) => { setProfile(value); setRows([]); setRejected([]); setImportSummary(null); setRequestId(null); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="universal-gs1">Universal GS1</SelectItem>{kenyaConfiguration && <SelectItem value="kenya-configurable-v1">Kenya configurable profile</SelectItem>}</SelectContent></Select>{!kenyaConfiguration && <p className="mt-1 text-xs text-muted-foreground">Kenya country profile is not configured and enabled for this company.</p>}</div><div><Label>Serial source</Label><Select disabled={Boolean(pendingAttempt)} value={provider} onValueChange={(value: string) => setProvider(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="csv">External CSV</SelectItem><SelectItem value="trusttags">TrustTags supplied file</SelectItem></SelectContent></Select></div><div><Label>Product and batch</Label><Select disabled={Boolean(pendingAttempt)} value={selectedId} onValueChange={(value: string) => { setSelectedId(value); setRows([]); setRejected([]); setImportSummary(null); setRequestId(null); }}><SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger><SelectContent>{skus.map((sku) => <SelectItem key={sku.id} value={sku.id}>{sku.sku_code} · {sku.batch} · GTIN {sku.gtin || 'not linked'}</SelectItem>)}</SelectContent></Select></div><div className="rounded-md border p-3 text-sm"><Label>Plant and production line</Label><p className="mt-1">{scopeLoading ? 'Loading authorized work area…' : scopeError || (plantId && lineId ? `${plants.find((item) => item.id === plantId)?.name || 'Plant'} · ${lines.find((item) => item.id === lineId)?.name || 'Line'}` : 'Select an authorized plant and line from the work area selector above.')}</p></div>{selected && <div className="rounded-md border p-3 text-sm md:col-span-2"><Label>SKU Master label details</Label><p className="mt-1">MFD {selected.mfd || 'N/A'} · Expiry {selected.expiry || 'N/A'} · MRP {selected.mrp ?? 'N/A'}</p></div>}{profile === 'kenya-configurable-v1' && <div><Label>Product registration (if required by this profile)</Label><Input disabled={Boolean(pendingAttempt)} value={productRegistration} onChange={(event) => setProductRegistration(event.target.value)} /></div>}<div><Label>Expected accepted quantity (optional)</Label><Input disabled={Boolean(pendingAttempt)} type="number" min="1" value={expectedQuantity} onChange={(event) => { setExpectedQuantity(event.target.value); setRequestId(null); }} /></div><div className="flex flex-wrap items-end gap-2"><Button disabled={Boolean(pendingAttempt)} variant="outline" onClick={downloadTemplate}>Download CSV template</Button><label><Input disabled={Boolean(pendingAttempt)} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) importCsv(file); }} /><Button type="button" variant="outline" asChild><span>Import CSV</span></Button></label></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Validation result</CardTitle><CardDescription>{rows.length} accepted · {rejected.length - rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} rejected · {rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} duplicate. Import rechecks company, selected SKU Master, plant and line server-side.</CardDescription></CardHeader><CardContent><div className="grid gap-4 md:grid-cols-2"><div><h3 className="font-medium text-green-700">Accepted</h3><div className="mt-2 max-h-48 overflow-auto text-sm">{rows.map((row, index) => <div key={`${String(row.serial_number)}-${index}`} className="border-b py-1 font-mono">{String(row.serial_number ?? row.serial)}</div>)}{!rows.length && <p className="text-gray-500">No accepted serials yet.</p>}</div></div><div><h3 className="font-medium text-red-700">Rejected and duplicate</h3><div className="mt-2 max-h-48 overflow-auto text-sm">{rejected.map((item, index) => <div key={index} className="border-b py-1">{String(item.row.serial_number ?? item.row.serial ?? 'blank')} · {item.reason}</div>)}{!rejected.length && <p className="text-gray-500">No rejected serials yet.</p>}</div></div></div>{importSummary && <p className="mt-3 text-sm">Server result: {importSummary.imported} imported · {importSummary.duplicates} duplicate · {importSummary.invalid} rejected.</p>}<div className="mt-4 flex flex-wrap gap-2"><Button disabled={busy || !rows.length || (!pendingAttempt && (scopeLoading || !plantId || !lineId))} onClick={() => void saveAccepted()}>{pendingAttempt ? 'Retry same receipt request' : 'Confirm and save accepted serials'}</Button><Button variant="outline" disabled={!rows.length && !rejected.length} onClick={download}>Download reconciliation CSV</Button>{latestImportSessionId && canPrintHistory && <Button asChild><Link href={`/dashboard/operations/print-center/imports/${encodeURIComponent(latestImportSessionId)}`}>Print Imported Labels</Link></Button>}</div></CardContent></Card>
    {request && <Card><CardHeader><CardTitle>Receipt reconciliation</CardTitle></CardHeader><CardContent className="text-sm"><p>Request ID: <span className="font-mono">{request.id}</span></p><p>Status: {request.status}</p><p>Timestamp: {new Date(request.at).toLocaleString()}</p><p className="mt-2 text-gray-600">Receipt is recorded through the existing company-scoped ERP ingestion path. The selected provider integration status does not represent provider approval.</p></CardContent></Card>}
    <Card><CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Import History</CardTitle><CardDescription>Completed unit imports in this company. Archived imports are hidden from the active list.</CardDescription></div><Button variant="outline" onClick={() => setShowArchived((value) => !value)}>{showArchived ? 'Show active imports' : 'Show archived imports'}</Button></div></CardHeader><CardContent className="overflow-x-auto">{historyLoading ? <p className="py-4 text-sm text-muted-foreground">Loading import history…</p> : <table className="w-full min-w-[980px] text-left text-sm"><thead><tr className="border-b"><th className="p-2">Import date</th><th className="p-2">SKU / batch</th><th className="p-2">Plant / line</th><th className="p-2">Accepted</th><th className="p-2">Label / print status</th><th className="p-2">Shipment status</th><th className="p-2">Actions</th></tr></thead><tbody>{history.map((item) => <tr key={item.id} className="border-b align-top"><td className="p-2">{new Date(item.created_at).toLocaleString()}</td><td className="p-2">{item.sku}<div className="text-xs text-muted-foreground">{item.batch}</div></td><td className="p-2">{item.plant_line}</td><td className="p-2">{item.accepted_quantity}</td><td className="p-2">{item.label_status}<div className="text-xs capitalize text-muted-foreground">Print: {item.print_status}</div></td><td className="p-2">{item.shipment_status}</td><td className="p-2"><div className="flex min-w-64 flex-wrap gap-1">{item.linkable_legacy && <Button size="sm" variant="outline" disabled={linkingLegacy || !plantId || !lineId} onClick={() => void linkVerifiedLegacyImport(item.id)}>{linkingLegacy ? 'Linking…' : 'Link to Plant/Line'}</Button>}{item.linked && canPrintHistory && <Button size="sm" variant="outline" asChild><Link href={`/dashboard/operations/print-center/imports/${encodeURIComponent(item.id)}`}>Preview / Print / Download Labels</Link></Button>}<Button size="sm" variant="outline" onClick={() => setHistoryDetailsId(historyDetailsId === item.id ? '' : item.id)}>View Details</Button>{item.can_archive && <Button size="sm" variant="outline" disabled={historyActionId === item.id} onClick={() => void setImportArchiveState(item, 'archive')}>Archive</Button>}{showArchived && item.can_restore && <Button size="sm" variant="outline" disabled={historyActionId === item.id} onClick={() => void setImportArchiveState(item, 'restore')}>Restore</Button>}</div>{historyDetailsId === item.id && <div className="mt-2 max-w-xl space-y-1 rounded border bg-slate-50 p-3 text-xs"><div>Import session: <span className="font-mono">{item.id}</span></div><div>Accepted: {item.accepted_quantity} · Duplicate: {item.duplicate_count} · Rejected: {item.rejected_count}</div><div>Shipment assignment: {item.shipment_status}</div>{item.archived_at && <div>Archived: {new Date(item.archived_at).toLocaleString()}</div>}{item.restored_at && <div>Last restored: {new Date(item.restored_at).toLocaleString()}</div>}<div className="max-h-32 overflow-auto font-mono">{item.accepted_serials.map((serial) => <div key={serial}>{serial}</div>)}</div></div>}</td></tr>)}</tbody></table>}{!historyLoading && !history.length && <p className="py-4 text-sm text-muted-foreground">{showArchived ? 'No archived imports.' : 'No completed imports yet.'}</p>}{hasMoreHistory && !historyLoading && <div className="pt-3"><Button variant="outline" onClick={() => void loadHistory(true)}>Load more imports</Button></div>}</CardContent></Card>
  </div>;
}
