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

type PrintFormat = 'PDF' | 'PNG' | 'ZPL' | 'EPL' | 'CSV' | 'TXT';
const esc = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

async function recordManifest(input: { format: PrintFormat; count: number; batchId: string | null; template: string; checksum: string; status?: 'reprinted' }) {
  const requestId = createIdempotencyKey();
  const response = await fetch('/api/print/manifests', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, format: input.format.toLowerCase(), item_count: input.count, generation_batch_id: input.batchId, template_key: input.template, checksum_sha256: input.checksum, status: input.status }) });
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
  const [format, setFormat] = useState<PrintFormat>('PDF'); const [batch, setBatch] = useState(''); const [level, setLevel] = useState('unit');
  const [template, setTemplate] = useState('standard-unit'); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  async function refresh() { const [a, b] = await Promise.all([fetch('/api/print/manifests', { cache: 'no-store' }).then((r) => r.json()), fetch('/api/print/dispositions', { cache: 'no-store' }).then((r) => r.json())]); setManifests(a.items || []); setDispositions(b.items || []); }
  useEffect(() => { refresh().catch(() => setMessage('Could not load print history.')); }, []);

  async function exportBatch() {
    setBusy(true); setMessage('');
    try {
      if (!batch.trim()) throw new Error('Enter a generation batch ID.');
      const response = await fetch(`/api/print/labels?generation_batch_id=${encodeURIComponent(batch.trim())}&level=${level}`, { cache: 'no-store' });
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
      const manifest = await recordManifest({ format, count: items.length, batchId: batch.trim(), template, checksum });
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
        const data: LabelData = { id: label.id, payload: label.payload, codeType: label.code_type === 'QR' ? 'QR' : 'DATAMATRIX', displayText: `${label.gtin || ''} | ${label.batch || ''} | ${label.serial}` };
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
    <Card><CardHeader><CardTitle>Batch print</CardTitle><CardDescription>Choose a company generation batch and packaging level. The downloadable file and manifest use the same accepted labels.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-4"><div><Label>Generation batch ID</Label><Input value={batch} onChange={(event) => setBatch(event.target.value)} /></div><div><Label>Packaging level</Label><Select value={level} onValueChange={(value: string) => setLevel(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{['unit', 'box', 'carton', 'pallet'].map((item) => <SelectItem key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</SelectItem>)}</SelectContent></Select></div><div><Label>Template</Label><Select value={template} onValueChange={(value: string) => setTemplate(value)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="standard-unit">Standard unit</SelectItem><SelectItem value="compact-sscc">Compact SSCC</SelectItem><SelectItem value="warehouse">Warehouse</SelectItem></SelectContent></Select></div><div><Label>Output format</Label><Select value={format} onValueChange={(value: string) => setFormat(value as PrintFormat)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['PDF', 'PNG', 'ZPL', 'EPL', 'CSV', 'TXT'] as PrintFormat[]).map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div><Button disabled={busy || !batch.trim()} onClick={() => void exportBatch()} className="md:col-span-4">{busy ? 'Preparing file…' : 'Generate and download labels'}</Button></CardContent></Card>
    <Card><CardHeader><CardTitle>Reprint, reject or damage</CardTitle><CardDescription>Every disposition requires a reason. Reprints reuse the original serial and record a manifest.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-4"><div><Label>Unit serial</Label><Input value={serial} onChange={(event) => setSerial(event.target.value)} /></div><div><Label>Disposition</Label><Select value={disposition} onValueChange={setDisposition}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="reprint_requested">Reprint</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="damaged">Damaged</SelectItem><SelectItem value="voided">Voided</SelectItem></SelectContent></Select></div><div><Label>Reason</Label><Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></div><div className="flex items-end"><Button disabled={busy || !serial.trim() || !reason.trim()} onClick={() => void recordDisposition()}>{disposition === 'reprint_requested' ? 'Export reprint' : 'Record disposition'}</Button></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Print and disposition history</CardTitle><CardDescription>{manifests.length} manifest(s) · {dispositions.length} disposition(s)</CardDescription></CardHeader><CardContent className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Created</th><th className="p-2">Format / template</th><th className="p-2">Items / serial</th><th className="p-2">Status / reason</th><th className="p-2">Request / actions</th></tr></thead><tbody>{manifests.map((row) => <tr key={`m-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2 uppercase">{row.format} · {row.template_key || '—'}</td><td className="p-2">{row.item_count}</td><td className="p-2"><div>{row.status}</div>{(row.events || []).map((event: any) => <div className="text-xs text-gray-500" key={event.id}>{event.status} · {event.reason || 'confirmed'} · {new Date(event.event_time).toLocaleString()}</div>)}</td><td className="p-2"><div className="font-mono text-xs">{row.request_id || '—'}</div><div className="mt-2 flex flex-wrap gap-1">{row.status === 'generated' && <><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'printed')}>Mark printed</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'damaged')}>Damaged</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'rejected')}>Rejected</Button></>}</div></td></tr>)}{dispositions.map((row) => <tr key={`d-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2">{row.disposition}</td><td className="p-2 font-mono">{row.serial}</td><td className="p-2">{row.reason}</td><td className="p-2">—</td></tr>)}</tbody></table>{!manifests.length && !dispositions.length && <p className="py-6 text-sm text-gray-500">No print history recorded yet.</p>}</CardContent></Card></div>;
}
