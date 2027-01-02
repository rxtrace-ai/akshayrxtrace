'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { saveAs } from 'file-saver';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { exportLabels, renderRawLabels, type LabelData } from '@/lib/labelExporter';
import { createIdempotencyKey } from '@/lib/http/idempotencyKey';
import { formatUnitLabelDetails } from '@/lib/printCenter/unitLabelDetails';

type OutputFormat = 'PDF' | 'PNG' | 'JPG' | 'ZPL' | 'EPL' | 'CSV' | 'TXT';

export default function ImportedLabelsPage() {
  const params = useParams<{ sessionId: string }>();
  const sessionId = String(params.sessionId || '');
  const [items, setItems] = useState<any[]>([]);
  const [selection, setSelection] = useState<any>(null);
  const [canPrint, setCanPrint] = useState(false);
  const [format, setFormat] = useState<OutputFormat>('PDF');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const labels: LabelData[] = useMemo(() => items.map((item) => ({
    id: String(item.id), payload: String(item.payload || ''), codeType: 'DATAMATRIX',
    displayText: formatUnitLabelDetails({ product: item.sku_code || 'Imported product', gtin: item.gtin, batch: item.batch, mfd: item.mfd, expiry: item.expiry, mrp: item.mrp, serial: item.serial }),
    metadata: { packagingLevel: 'unit', product: item.sku_code || 'Imported product', gtin: item.gtin || '', batch: item.batch || '', mfd: item.mfd || '', expiry: item.expiry || '', mrp: item.mrp ?? '', packageQuantity: 1, serial: item.serial },
  })), [items]);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    setLoading(true);
    fetch(`/api/print/labels?import_session_id=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
      .then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load original imported labels.'); return body; })
      .then((body) => { if (!active) return; setItems(body.items || []); setSelection(body.selection || null); setCanPrint(Boolean(body.selection?.can_print)); })
      .catch((error) => { if (active) setMessage(error instanceof Error ? error.message : 'Could not load imported labels.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [sessionId]);

  async function saveManifest(exportFormat: OutputFormat) {
    if (!items.length || !selection) throw new Error('No saved accepted labels are available.');
    const canonical = JSON.stringify(items.map((item) => ({ id: item.id, serial: item.serial, payload: item.payload })));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    const checksum = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const requestId = createIdempotencyKey();
    const response = await fetch('/api/print/manifests', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
      body: JSON.stringify({
        request_id: requestId, format: exportFormat.toLowerCase(), item_count: items.length,
        import_session_id: sessionId, generation_batch_ids: selection.generation_batch_ids,
        sku_code: selection.sku_code || undefined, product_batch: selection.batch || undefined, packaging_level: 'unit',
        label_references: items.map((item) => item.id), identifier_references: items.map((item) => item.serial),
        checksum_sha256: checksum, template_key: 'standard-unit', plant_id: selection.plant_id,
        production_line_id: selection.production_line_id,
      }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not record imported label print history.');
    return body.item;
  }

  async function exportCurrent(openPrintDialog = false) {
    setBusy(true); setMessage('');
    try {
      const output = format;
      if (output === 'CSV' || output === 'TXT') {
        saveAs(new Blob([renderRawLabels(labels, output)], { type: output === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `import-${sessionId}-labels.${output.toLowerCase()}`);
      } else if (openPrintDialog) {
        await exportLabels(labels, 'PRINT', `import-${sessionId}-labels.pdf`);
      } else {
        await exportLabels(labels, output, `import-${sessionId}-labels.${output.toLowerCase()}`);
      }
      const manifest = await saveManifest(openPrintDialog ? 'PDF' : output);
      setMessage(`${openPrintDialog ? 'Print dialog opened for' : 'Exported'} ${items.length} original imported labels. Print Center recorded manifest ${manifest.id}.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not export imported labels.'); }
    finally { setBusy(false); }
  }

  return <div className="mx-auto max-w-5xl space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-3xl font-semibold">Imported labels</h1><p className="mt-1 text-sm text-gray-600">Preview and print the original accepted serials from this ERP import.</p></div>
      <Button variant="outline" asChild><Link href="/dashboard/code-generation/unit/receive">Back to Import History</Link></Button>
    </div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Card>
      <CardHeader><CardTitle>Exact label selection</CardTitle><CardDescription>Each label uses its saved serial and payload. This screen does not generate new serials or consume code quota.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        {loading ? <p className="text-sm text-gray-600">Loading accepted labels…</p> : <>
          <p className="text-sm">{selection?.sku_code || 'Multiple SKUs'} · {selection?.batch || 'Multiple batches'} · {items.length} accepted label{items.length === 1 ? '' : 's'}</p>
          <div className="flex flex-wrap items-end gap-3">
            <div><Label>Download format</Label><Select value={format} onValueChange={(value: OutputFormat) => setFormat(value)}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent>{(['PDF', 'PNG', 'JPG', 'ZPL', 'EPL', 'CSV', 'TXT'] as OutputFormat[]).map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>
            <Button disabled={busy || !items.length || !canPrint} onClick={() => void exportCurrent(true)}>Print Imported Labels</Button>
            <Button variant="outline" disabled={busy || !items.length || !canPrint} onClick={() => void exportCurrent(false)}>Download Labels</Button>
          </div>
          <div className="max-h-[32rem] overflow-auto rounded-md border">
            <table className="w-full text-left text-sm"><thead className="sticky top-0 bg-white"><tr className="border-b"><th className="p-2">SKU</th><th className="p-2">Batch</th><th className="p-2">MFD</th><th className="p-2">Expiry</th><th className="p-2">MRP</th><th className="p-2">Original serial</th><th className="p-2">Saved payload</th></tr></thead>
              <tbody>{items.map((item) => <tr key={item.id} className="border-b align-top"><td className="p-2">{item.sku_code || '—'}</td><td className="p-2">{item.batch || '—'}</td><td className="p-2">{item.mfd || '—'}</td><td className="p-2">{item.expiry || '—'}</td><td className="p-2">{item.mrp ?? '—'}</td><td className="p-2 font-mono">{item.serial}</td><td className="max-w-md break-all p-2 font-mono text-xs">{item.payload}</td></tr>)}</tbody>
            </table>
            {!items.length && <p className="p-4 text-sm text-muted-foreground">No accepted labels are available. A verified legacy import must first be linked to a plant and line.</p>}
          </div>
        </>}
      </CardContent>
    </Card>
  </div>;
}
