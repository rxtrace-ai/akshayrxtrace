'use client';
import { useEffect, useState } from 'react';
import { saveAs } from 'file-saver';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { exportLabels, type LabelData } from '@/lib/labelExporter';
import { createIdempotencyKey } from '@/lib/http/idempotencyKey';
import { createReprintLabel, type PrintLevel } from '@/lib/printCenter/selection';

type PrintFormat = 'PDF' | 'PNG' | 'ZPL' | 'EPL' | 'CSV' | 'TXT';
type PrintSku = { id: string | null; sku_code: string; sku_name: string };
type PrintBatch = { sku_code: string; batch: string; gtin: string | null; expiry: string | null; available_by_level: Record<PrintLevel, number> };
const esc = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

async function recordManifest(input: { format: PrintFormat; count: number; batchId?: string | null; template: string; checksum: string; status?: 'reprinted'; skuCode?: string; batch?: string; level?: PrintLevel; generationBatchIds?: string[] }) {
  const requestId = createIdempotencyKey();
  const response = await fetch('/api/print/manifests', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, format: input.format.toLowerCase(), item_count: input.count, generation_batch_id: input.batchId || null, generation_batch_ids: input.generationBatchIds, sku_code: input.skuCode, product_batch: input.batch, packaging_level: input.level, template_key: input.template, checksum_sha256: input.checksum, status: input.status }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Could not record print manifest');
  return body.item;
}

async function hashText(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export default function PrintCenterPage() {
  const [manifests, setManifests] = useState<any[]>([]); const [dispositions, setDispositions] = useState<any[]>([]);
  const [serial, setSerial] = useState(''); const [reason, setReason] = useState(''); const [disposition, setDisposition] = useState('reprint_requested');
  const [format, setFormat] = useState<PrintFormat>('PDF'); const [skus, setSkus] = useState<PrintSku[]>([]); const [skuCode, setSkuCode] = useState(''); const [batches, setBatches] = useState<PrintBatch[]>([]); const [batch, setBatch] = useState(''); const [level, setLevel] = useState<PrintLevel>('unit'); const [quantity, setQuantity] = useState('1'); const [catalogBusy, setCatalogBusy] = useState(false);
  const [template, setTemplate] = useState('standard-unit'); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const selectedSku = skus.find((sku) => sku.sku_code.toUpperCase() === skuCode.toUpperCase());
  const batchOptions = [...new Map(batches.map((item) => [item.batch.toUpperCase(), item])).values()];
  const selectedBatch = batchOptions.find((item) => item.batch.toUpperCase() === batch.toUpperCase());
  const available = selectedBatch?.available_by_level[level] || 0;
  async function refresh() { const [a, b] = await Promise.all([fetch('/api/print/manifests', { cache: 'no-store' }).then((r) => r.json()), fetch('/api/print/dispositions', { cache: 'no-store' }).then((r) => r.json())]); setManifests(a.items || []); setDispositions(b.items || []); }
  useEffect(() => { refresh().catch(() => setMessage('Could not load print history.')); fetch('/api/print/options', { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKUs'); setSkus(body.items || []); }).catch(() => setMessage('Could not load company SKUs.')); }, []);
  useEffect(() => {
    if (!skuCode) { setBatches([]); setBatch(''); return; }
    let active = true; setCatalogBusy(true); setBatch(''); setQuantity('1');
    fetch(`/api/print/options?sku_code=${encodeURIComponent(skuCode)}`, { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKU batches'); if (active) setBatches(body.items || []); }).catch((error) => { if (active) setMessage(error instanceof Error ? error.message : 'Could not load SKU batches'); }).finally(() => { if (active) setCatalogBusy(false); });
    return () => { active = false; };
  }, [skuCode]);
  useEffect(() => { if (available > 0) setQuantity((current) => String(Math.min(Math.max(Number(current) || 1, 1), available))); else setQuantity('1'); }, [batch, level, available]);

  async function exportBatch() {
    setBusy(true); setMessage('');
    try {
      if (!skuCode || !batch.trim() || !selectedBatch) throw new Error('Select an SKU and batch first.');
      const count = Number(quantity);
      if (!Number.isInteger(count) || count < 1 || count > available) throw new Error(`Choose a quantity from 1 to ${available} accepted labels.`);
      const response = await fetch(`/api/print/labels?sku_code=${encodeURIComponent(skuCode)}&batch=${encodeURIComponent(batch.trim())}&level=${level}&quantity=${count}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not load print batch');
      const items = body.items || [];
      const canonical = JSON.stringify(items.map((item: any) => ({ id: item.id, payload: item.payload, serial: item.serial, gtin: item.gtin, batch: item.batch })));
      const checksum = await hashText(canonical);
      if (format === 'CSV' || format === 'TXT') {
        const rows = items.map((item: any) => [level, item.gtin, item.batch, item.expiry, item.serial, level === 'unit' ? '' : item.serial, item.payload]);
        const content = format === 'CSV'
          ? [['level', 'gtin', 'batch', 'expiry', 'serial', 'sscc', 'payload'], ...rows].map((row) => row.map(esc).join(',')).join('\r\n')
          : [['level', 'gtin', 'batch', 'expiry', 'serial', 'sscc', 'payload'], ...rows].map((row) => row.map((value: unknown) => String(value ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')).join('\r\n');
        saveAs(new Blob([content], { type: format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      } else {
        const labels: LabelData[] = items.map((item: any) => ({ id: String(item.id), payload: String(item.payload || ''), codeType: item.code_type === 'QR' ? 'QR' : 'DATAMATRIX', displayText: level === 'unit' ? `${item.gtin || ''} | ${item.batch || ''} | ${item.serial}` : `SSCC ${item.serial}` }));
        await exportLabels(labels, format, `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      }
      const manifest = await recordManifest({ format, count: items.length, batchId: body.selection?.generation_batch_ids?.length === 1 ? body.selection.generation_batch_ids[0] : null, generationBatchIds: body.selection?.generation_batch_ids || [], skuCode: body.selection?.sku_code || skuCode, batch: body.selection?.batch || batch, level, template, checksum });
      setMessage(`Downloaded ${items.length} ${level} label(s). Manifest ${manifest.id} is recorded as generated.`);
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not export print batch'); }
    finally { setBusy(false); }
  }

  async function recordDisposition() {
    setBusy(true); setMessage('');
    try {
      let label: any = null;
      if (disposition === 'reprint_requested') {
        const lookup = await fetch(`/api/print/labels?serial=${encodeURIComponent(serial)}`, { cache: 'no-store' }); const found = await lookup.json();
        if (!lookup.ok) throw new Error(found.error || 'Label not found'); label = found.item;
        const original = createReprintLabel({ id: label.id, serial: label.serial, payload: label.payload });
        const data: LabelData = { id: original.id, payload: original.payload, codeType: label.code_type === 'QR' ? 'QR' : 'DATAMATRIX', displayText: `${label.gtin || ''} | ${label.batch || ''} | ${original.serial}` };
        if (format === 'CSV' || format === 'TXT') {
          const columns = ['level', 'gtin', 'batch', 'expiry', 'serial', 'sscc', 'payload'];
          const values = ['unit', label.gtin, label.batch, label.expiry, label.serial, '', label.payload];
          const content = format === 'CSV' ? [columns, values].map((row) => row.map(esc).join(',')).join('\r\n') : [columns, values].map((row) => row.map((value) => String(value ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')).join('\r\n');
          saveAs(new Blob([content], { type: format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `reprint_${serial}.${format.toLowerCase()}`);
        } else await exportLabels([data], format, `reprint_${serial}.${format.toLowerCase()}`);
        await recordManifest({ format, count: 1, batchId: label.generation_batch_id || null, template, checksum: await hashText(JSON.stringify(data)), status: 'reprinted' });
      }
      const res = await fetch('/api/print/dispositions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serial, reason, disposition }) }); const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Could not save disposition');
      setMessage(disposition === 'reprint_requested' ? 'Reprint file exported and audited.' : 'Label disposition recorded.'); setSerial(''); setReason(''); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save disposition'); }
    finally { setBusy(false); }
  }
  async function markManifest(row: any, status: 'printed' | 'damaged' | 'rejected') {
    const reason = status === 'printed' ? null : window.prompt(`Reason for marking this manifest ${status}:`)?.trim() || null;
    if (status !== 'printed' && !reason) return;
    setBusy(true); setMessage('');
    try {
      const requestId = createIdempotencyKey();
      const response = await fetch(`/api/print/manifests/${encodeURIComponent(row.id)}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ status, reason, request_id: requestId }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not update print status');
      setMessage(`Manifest marked ${status}; the status change is in the audit history.`); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update print status'); }
    finally { setBusy(false); }
  }
  return <div className="mx-auto max-w-6xl space-y-6"><div><h1 className="text-3xl font-semibold">Print Center</h1><p className="mt-1 text-sm text-gray-600">Download unit and SSCC label files, then reconcile print dispositions.</p></div>{message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}<Alert className="border-blue-200 bg-blue-50"><AlertDescription>PDF, PNG, ZPL, EPL, CSV and TXT files are generated for download. Direct CIJ/TIJ printer control stays behind an optional hardware adapter.</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Batch print</CardTitle><CardDescription>Select a SKU and batch to load accepted labels. The internal generation batch is resolved and validated automatically.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-3"><div><Label>SKU</Label><Select value={skuCode} onValueChange={setSkuCode}><SelectTrigger><SelectValue placeholder="Select SKU" /></SelectTrigger><SelectContent>{skus.map((item) => <SelectItem key={item.sku_code} value={item.sku_code}>{item.sku_name} · {item.sku_code}</SelectItem>)}</SelectContent></Select></div><div><Label>Batch</Label><Select value={batch} onValueChange={setBatch} disabled={!skuCode || catalogBusy}><SelectTrigger><SelectValue placeholder={catalogBusy ? 'Loading batches…' : 'Select batch'} /></SelectTrigger><SelectContent>{batchOptions.map((item) => <SelectItem key={`${item.batch}-${item.gtin}-${item.expiry}`} value={item.batch}>{item.batch} · expires {item.expiry || '—'}</SelectItem>)}</SelectContent></Select></div><div><Label>Packaging level</Label><Select value={level} onValueChange={(value: string) => setLevel(value as PrintLevel)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['unit', 'box', 'carton', 'pallet'] as PrintLevel[]).map((item) => <SelectItem key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</SelectItem>)}</SelectContent></Select></div><div><Label>Template</Label><Select value={template} onValueChange={setTemplate}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="standard-unit">Standard unit</SelectItem><SelectItem value="compact-sscc">Compact SSCC</SelectItem><SelectItem value="warehouse">Warehouse</SelectItem></SelectContent></Select></div><div><Label>Output format</Label><Select value={format} onValueChange={(value: string) => setFormat(value as PrintFormat)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['PDF', 'PNG', 'ZPL', 'EPL', 'CSV', 'TXT'] as PrintFormat[]).map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div><div><Label>Quantity · {available} accepted available</Label><Input type="number" min={1} max={available} value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={!selectedBatch || available < 1} /></div>{selectedBatch && <div className="md:col-span-3 rounded-md border p-3 text-sm"><div><strong>{selectedSku?.sku_name || selectedBatch.sku_code}</strong> · SKU {selectedBatch.sku_code}</div><div>GTIN {selectedBatch.gtin || '—'} · Batch {selectedBatch.batch} · Expiry {selectedBatch.expiry || '—'}</div>{available < 1 && <p className="mt-2 text-amber-700">No printable {level} labels exist for this SKU and batch.</p>}</div>}{skuCode && !catalogBusy && batches.length === 0 && <p className="md:col-span-3 text-sm text-amber-700">No accepted label batches exist for this SKU.</p>}<Button disabled={busy || !selectedBatch || available < 1 || Number(quantity) < 1 || Number(quantity) > available} onClick={() => void exportBatch()} className="md:col-span-3">{busy ? 'Preparing file…' : 'Generate and download labels'}</Button></CardContent></Card>
    <Card><CardHeader><CardTitle>Reprint, reject or damage</CardTitle><CardDescription>Every disposition requires a reason. Reprints reuse the original serial and record a manifest.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-4"><div><Label>Unit serial</Label><Input value={serial} onChange={(event) => setSerial(event.target.value)} /></div><div><Label>Disposition</Label><Select value={disposition} onValueChange={setDisposition}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="reprint_requested">Reprint</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="damaged">Damaged</SelectItem><SelectItem value="voided">Voided</SelectItem></SelectContent></Select></div><div><Label>Reason</Label><Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></div><div className="flex items-end"><Button disabled={busy || !serial.trim() || !reason.trim()} onClick={() => void recordDisposition()}>{disposition === 'reprint_requested' ? 'Export reprint' : 'Record disposition'}</Button></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Print and disposition history</CardTitle><CardDescription>{manifests.length} manifest(s) · {dispositions.length} disposition(s)</CardDescription></CardHeader><CardContent className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Created</th><th className="p-2">Format / template</th><th className="p-2">Items / serial</th><th className="p-2">Status / reason</th><th className="p-2">Request / actions</th></tr></thead><tbody>{manifests.map((row) => <tr key={`m-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2 uppercase">{row.format} · {row.template_key || '—'}</td><td className="p-2">{row.item_count}</td><td className="p-2"><div>{row.status}</div>{(row.events || []).map((event: any) => <div className="text-xs text-gray-500" key={event.id}>{event.status} · {event.reason || 'confirmed'} · {new Date(event.event_time).toLocaleString()}</div>)}</td><td className="p-2"><div className="font-mono text-xs">{row.request_id || '—'}</div><div className="mt-2 flex flex-wrap gap-1">{row.status === 'generated' && <><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'printed')}>Mark printed</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'damaged')}>Damaged</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'rejected')}>Rejected</Button></>}</div></td></tr>)}{dispositions.map((row) => <tr key={`d-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2">{row.disposition}</td><td className="p-2 font-mono">{row.serial}</td><td className="p-2">{row.reason}</td><td className="p-2">—</td></tr>)}</tbody></table>{!manifests.length && !dispositions.length && <p className="py-6 text-sm text-gray-500">No print history recorded yet.</p>}</CardContent></Card></div>;
}
