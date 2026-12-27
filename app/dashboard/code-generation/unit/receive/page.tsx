'use client';

import { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { validateReceivedSerialRows, type ReceivedSerialRow } from '@/lib/phase1/uiWorkflows';
import { validateGTIN } from '@/lib/gs1/gtin';

type Sku = { id: string; sku_code: string; gtin: string | null; batch: string; expiry: string; mfd?: string | null };

export default function ReceiveFromTrustTagsPage() {
  const [skus, setSkus] = useState<Sku[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [country, setCountry] = useState('KE');
  const [provider, setProvider] = useState('trusttags');
  const [rows, setRows] = useState<ReceivedSerialRow[]>([]);
  const [rejected, setRejected] = useState<Array<{ row: ReceivedSerialRow; reason: string }>>([]);
  const [expectedQuantity, setExpectedQuantity] = useState('');
  const [importSummary, setImportSummary] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState<{ id: string; status: string; at: string } | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const selected = useMemo(() => skus.find((item) => item.id === selectedId), [skus, selectedId]);

  useEffect(() => { fetch('/api/skus?scope=unit_master', { cache: 'no-store' }).then((r) => r.json()).then((out) => { const items = out.items || []; setSkus(items); if (items[0]) setSelectedId(items[0].id); }).catch(() => setMessage('Could not load products.')); }, []);

  function validate(input: ReceivedSerialRow[]) {
    setRequestId(null);
    if (!selected) { setMessage('Select a product and batch before importing serials.'); return; }
    if (country === 'KE' && (!selected.gtin || !validateGTIN(selected.gtin).valid || !selected.batch.trim())) {
      setRows([]); setRejected(input.map((row) => ({ row, reason: 'Kenya serial receipt requires a linked batch and valid numeric GS1 GTIN' }))); setImportSummary(null);
      setMessage('Kenya serial receipt requires a linked batch and valid numeric GS1 GTIN. Select or correct a SKU Master record.'); return;
    }
    const result = validateReceivedSerialRows(input, { skuCode: selected.sku_code, batch: selected.batch, gtin: selected.gtin });
    setRows(result.accepted); setRejected(result.rejected); setImportSummary(null);
    const quantityMismatch = expectedQuantity && Number(expectedQuantity) !== result.accepted.length;
    setMessage(`${result.accepted.length} accepted, ${result.rejected.length} rejected, ${result.rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} duplicate${quantityMismatch ? `; expected ${expectedQuantity} accepted serials` : ''}.`);
  }

  function importCsv(file: File) {
    Papa.parse<ReceivedSerialRow>(file, { header: true, skipEmptyLines: true, complete: (result) => validate(result.data), error: () => setMessage('CSV could not be parsed.') });
  }

  async function fetchApproved() {
    setBusy(true); setMessage('');
    try {
      if (!selected) throw new Error('Select a product and batch first.');
      const id = crypto.randomUUID();
      const response = await fetch('/api/integrations/trusttags/serials/receive', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id }, body: JSON.stringify({ request_id: id, product_id: selected.id, batch: selected.batch, gtin: selected.gtin, environment: 'sandbox' }) });
      const data = await response.json();
      setRequest({ id, status: data?.status || (response.ok ? 'pending' : 'error'), at: data?.data?.receivedAt || new Date().toISOString() });
      if (!response.ok) throw new Error(data?.errors?.[0] || 'Could not check TrustTags serial availability.');
      setMessage('Awaiting provider API approval. No vendor request was sent. Import an approved CSV or use the request ID when coordinating the TrustTags sandbox contract.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not check TrustTags configuration.'); }
    finally { setBusy(false); }
  }

  async function saveAccepted() {
    if (!selected || !rows.length) return;
    if (expectedQuantity && Number(expectedQuantity) !== rows.length) { setMessage(`Quantity mismatch: expected ${expectedQuantity} accepted serials, found ${rows.length}. Correct the quantity or CSV before saving.`); return; }
    setBusy(true); setMessage('');
    const activeRequestId = requestId || crypto.randomUUID();
    setRequestId(activeRequestId);
    let outcome: 'uncertain' | 'rejected' = 'uncertain';
    try {
      const response = await fetch('/api/erp/ingest/unit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': activeRequestId }, body: JSON.stringify({ rows: rows.map((row) => ({ sku_code: selected.sku_code, gtin: selected.gtin, batch: selected.batch, expiry_date: selected.expiry, mfd: selected.mfd, serial_number: row.serial_number ?? row.serial })) }) });
      const data = await response.json();
      if (!response.ok) {
        outcome = response.status >= 500 || data?.code === 'import_in_progress' ? 'uncertain' : 'rejected';
        if (outcome === 'rejected') setRequestId(null);
        throw new Error(data?.code === 'import_in_progress' ? 'This receipt is still processing. Retry with the same request ID.' : data?.error || 'Could not save serials.');
      }
      setImportSummary(data?.results || null);
      setRequest({ id: activeRequestId, status: data?.success === false ? 'partial' : 'saved', at: new Date().toISOString() });
      setRequestId(null);
      setMessage(`Serial receipt saved. Accepted ${data?.results?.imported ?? rows.length}; duplicate ${data?.results?.duplicates ?? 0}; rejected ${data?.results?.invalid ?? 0}.`);
    } catch (error) { setRequest({ id: activeRequestId, status: outcome, at: new Date().toISOString() }); setMessage(error instanceof Error ? error.message : 'Could not save serials.'); }
    finally { setBusy(false); }
  }

  function download() {
    const accepted = rows.map((row) => ({ serial: String(row.serial_number ?? row.serial), status: 'accepted', reason: '' }));
    const rejectedRows = rejected.map((item) => ({ serial: String(item.row.serial_number ?? item.row.serial ?? ''), status: item.reason.toLowerCase().includes('duplicate') ? 'duplicate' : 'rejected', reason: item.reason }));
    const serverRows = importSummary?.row_results || [];
    const csv = Papa.unparse(serverRows.length ? serverRows : [...accepted, ...rejectedRows]); const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const link = document.createElement('a'); link.href = url; link.download = 'trusttags-reconciliation.csv'; link.click(); URL.revokeObjectURL(url);
  }

  return <div className="mx-auto max-w-5xl space-y-6">
    <div className="flex items-start justify-between gap-3"><div><h1 className="text-3xl font-semibold">Receive from TrustTags</h1><p className="mt-1 text-sm text-gray-600">Validate an approved serial list before it enters the unit serial ledger.</p></div><Button variant="outline" asChild><Link href="/dashboard/code-generation/unit">Back to Unit generation</Link></Button></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Alert className="border-amber-200 bg-amber-50"><AlertDescription>Live connector: Awaiting provider API approval. CSV receipt remains available; no undocumented TrustTags endpoint is called.</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Source and product</CardTitle><CardDescription>Credentials stay server-side; this screen never displays them.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-2"><div><Label>Country profile</Label><Select value={country} onValueChange={(value: string) => { setCountry(value); setRows([]); setRejected([]); setImportSummary(null); setRequestId(null); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="KE">Kenya</SelectItem></SelectContent></Select></div><div><Label>Portal</Label><Select value={provider} onValueChange={(value: string) => setProvider(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="trusttags">TrustTags</SelectItem></SelectContent></Select></div><div><Label>Product and batch</Label><Select value={selectedId} onValueChange={(value: string) => { setSelectedId(value); setRows([]); setRejected([]); setImportSummary(null); setRequestId(null); }}><SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger><SelectContent>{skus.map((sku) => <SelectItem key={sku.id} value={sku.id}>{sku.sku_code} · {sku.batch} · GTIN {sku.gtin || 'not linked'}</SelectItem>)}</SelectContent></Select></div><div><Label>Expected accepted quantity (optional)</Label><Input type="number" min="1" value={expectedQuantity} onChange={(event) => { setExpectedQuantity(event.target.value); setRequestId(null); }} /></div><div className="flex items-end gap-2"><Button disabled={busy} onClick={() => void fetchApproved()}>Check provider status</Button><label><Input type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) importCsv(file); }} /><Button type="button" variant="outline" asChild><span>Import CSV</span></Button></label></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Validation result</CardTitle><CardDescription>{rows.length} accepted · {rejected.length - rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} rejected · {rejected.filter((item) => item.reason.toLowerCase().includes('duplicate')).length} duplicate. Import rechecks company, product and batch server-side.</CardDescription></CardHeader><CardContent><div className="grid gap-4 md:grid-cols-2"><div><h3 className="font-medium text-green-700">Accepted</h3><div className="mt-2 max-h-48 overflow-auto text-sm">{rows.map((row, index) => <div key={`${String(row.serial_number)}-${index}`} className="border-b py-1 font-mono">{String(row.serial_number ?? row.serial)}</div>)}{!rows.length && <p className="text-gray-500">No accepted serials yet.</p>}</div></div><div><h3 className="font-medium text-red-700">Rejected and duplicate</h3><div className="mt-2 max-h-48 overflow-auto text-sm">{rejected.map((item, index) => <div key={index} className="border-b py-1">{String(item.row.serial_number ?? item.row.serial ?? 'blank')} · {item.reason}</div>)}{!rejected.length && <p className="text-gray-500">No rejected serials.</p>}</div></div></div>{importSummary && <p className="mt-3 text-sm">Server result: {importSummary.imported} imported · {importSummary.duplicates} duplicate · {importSummary.invalid} rejected.</p>}<div className="mt-4 flex flex-wrap gap-2"><Button disabled={busy || !rows.length} onClick={() => void saveAccepted()}>Confirm and save accepted serials</Button><Button variant="outline" disabled={!rows.length && !rejected.length} onClick={download}>Download reconciliation CSV</Button></div></CardContent></Card>
    {request && <Card><CardHeader><CardTitle>Receipt reconciliation</CardTitle></CardHeader><CardContent className="text-sm"><p>Request ID: <span className="font-mono">{request.id}</span></p><p>Status: {request.status}</p><p>Timestamp: {new Date(request.at).toLocaleString()}</p><p className="mt-2 text-gray-600">Provider responses are recorded idempotently. Live TrustTags retrieval remains unavailable until the official API contract and sandbox are approved. CSV serials are saved through the existing company-scoped ERP ingestion path.</p></CardContent></Card>}
  </div>;
}
