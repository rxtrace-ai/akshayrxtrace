'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { saveAs } from 'file-saver';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';
import { renderLabelsAsBlob, renderRawLabels, type LabelData } from '@/lib/labelExporter';
import { createPalletShippingLabels, shipmentManifestCsv, type ShipmentContentSnapshot } from '@/lib/traceability/shipment-documents';
import { renderShipmentManifestPdf, shipmentFileStem } from '@/lib/traceability/shipment-export';

type ShipmentRow = { id: string; shipment_number: string; destination_name: string; status: string };
type Printer = { id: string; printer_name: string; model?: string | null; connection_type: string; local_identifier?: string | null; windows_queue_name?: string | null; ip_address?: string | null; port?: number | null; baud_rate?: number | null; supported_formats?: string[]; is_active: boolean; plant_id?: string | null; production_line_id?: string | null; printer_type?: string | null };
type PrintManifest = { id: string; request_id: string; shipment_id: string; document_kind: string; shipment_document_version: number; status: string; format: string; item_count: number; printer_name?: string | null; reprint_reason?: string | null; identifier_references?: string[]; label_references?: string[]; created_at: string };
type DocKind = 'shipment_manifest' | 'pallet_shipping_labels';
type PrintableFormat = 'PDF' | 'ZPL' | 'EPL';
const escBytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
};
const sha256 = async (value: string | Blob) => {
  const data = typeof value === 'string' ? new TextEncoder().encode(value) : await value.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

export default function ShipmentDocumentsPanel() {
  const { plantId, lineId } = useOperationalContext();
  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [shipmentId, setShipmentId] = useState('');
  const [snapshot, setSnapshot] = useState<ShipmentContentSnapshot | null>(null);
  const [selectedPalletIds, setSelectedPalletIds] = useState<string[]>([]);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [printerId, setPrinterId] = useState('');
  const [format, setFormat] = useState<PrintableFormat>('PDF');
  const [history, setHistory] = useState<PrintManifest[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const selectedPrinter = useMemo(() => printers.find((item) => item.id === printerId) || null, [printers, printerId]);
  const shipmentForPdf = (source: ShipmentContentSnapshot) => ({ ...source, shipment: { ...source.shipment, status: shipments.find((item) => item.id === shipmentId)?.status || source.shipment.status } });

  const loadShipments = useCallback(async () => {
    const params = new URLSearchParams();
    if (plantId) params.set('plant_id', plantId);
    if (lineId) params.set('production_line_id', lineId);
    const response = await fetch(`/api/shipments${params.size ? `?${params}` : ''}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.errors?.[0] || 'Could not load shipments.');
    const rows = (body.data?.items || []) as ShipmentRow[];
    setShipments(rows);
    return rows;
  }, [plantId, lineId]);

  const loadHistory = useCallback(async (id: string) => {
    if (!id) { setHistory([]); return; }
    const response = await fetch(`/api/print/manifests?shipment_id=${encodeURIComponent(id)}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not load shipment print history.');
    setHistory(body.items || []);
  }, []);

  const loadSnapshot = useCallback(async (id: string) => {
    if (!id) { setSnapshot(null); return; }
    const response = await fetch(`/api/shipments/${encodeURIComponent(id)}/documents`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.errors?.[0] || 'Could not load the shipment snapshot.');
    setSnapshot(body.data.snapshot as ShipmentContentSnapshot);
    setSelectedPalletIds((body.data.snapshot.pallets || []).map((pallet: any) => String(pallet.id)));
  }, []);

  useEffect(() => {
    loadShipments().then((rows) => {
      const requestedId = new URLSearchParams(window.location.search).get('shipment_id');
      const selected = requestedId && rows.some((row) => row.id === requestedId) ? requestedId : rows[0]?.id || '';
      setShipmentId(selected);
    }).catch((error) => setMessage(error instanceof Error ? error.message : 'Could not load shipments.'));
  }, [loadShipments]);
  useEffect(() => { loadSnapshot(shipmentId).catch((error) => setMessage(error instanceof Error ? error.message : 'Could not load shipment snapshot.')); loadHistory(shipmentId).catch((error) => setMessage(error instanceof Error ? error.message : 'Could not load print history.')); }, [shipmentId, loadSnapshot, loadHistory]);
  useEffect(() => {
    let active = true;
    fetch('/api/print/printers?include_inactive=false', { cache: 'no-store' }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not load printer profiles.');
      if (active) setPrinters((body.items || []).filter((item: Printer) => item.is_active));
    }).catch((error) => { if (active) setMessage(error instanceof Error ? error.message : 'Could not load printers.'); });
    return () => { active = false; };
  }, []);

  const labelsFor = (palletIds?: string[]) => {
    if (!snapshot) throw new Error('Select a shipment first.');
    return createPalletShippingLabels(snapshot, palletIds) as LabelData[];
  };
  const audit = async (input: { kind: DocKind; format: string; count: number; checksum: string; refs?: string[]; ssccs?: string[]; status?: 'generated' | 'downloaded' | 'reprinted'; reprintReason?: string }) => {
    if (!snapshot) throw new Error('Select a shipment first.');
    const requestId = crypto.randomUUID();
    const response = await fetch('/api/print/manifests', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
      body: JSON.stringify({ request_id: requestId, shipment_id: shipmentId, document_kind: input.kind, shipment_document_version: snapshot.version, format: input.format.toLowerCase(), item_count: input.count, checksum_sha256: input.checksum, label_references: input.refs || [], identifier_references: input.ssccs || [], status: input.status || 'generated', reprint_reason: input.reprintReason || null, printer_profile_id: selectedPrinter?.id || null, printer_name: selectedPrinter?.printer_name || null, printer_model: selectedPrinter?.model || null, device_label: navigator.userAgent.slice(0, 120) }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not record shipment document history.');
    return body.item as PrintManifest;
  };
  const setPrintStatus = async (manifest: PrintManifest, status: 'queued' | 'sent_to_printer' | 'printed' | 'failed', reason?: string) => {
    const requestId = crypto.randomUUID();
    const response = await fetch(`/api/print/manifests/${encodeURIComponent(manifest.id)}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, status, reason: reason || null, agent_result: status === 'failed' }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not update shipment print status.');
  };
  const printBlob = async (kind: DocKind, labels?: LabelData[], reprintReason?: string, reprintRefs?: string[], reprintSsccs?: string[]) => {
    if (!snapshot) throw new Error('Select a shipment first.');
    if (!selectedPrinter) throw new Error('Select an active printer profile.');
    if (['cij', 'tij'].includes(String((selectedPrinter as any).printer_type || '').toLowerCase())) throw new Error('Model protocol required for this printer.');
    const chosenLabels = kind === 'pallet_shipping_labels' ? labels || labelsFor() : [];
    const rendered = kind === 'shipment_manifest'
      ? await renderShipmentManifestPdf(shipmentForPdf(snapshot), `${window.location.origin}/dashboard/shipments/${encodeURIComponent(shipmentId)}`)
      : format === 'PDF' ? await renderLabelsAsBlob(chosenLabels, 'PDF') : null;
    const raw = kind === 'pallet_shipping_labels' && format !== 'PDF' ? renderRawLabels(chosenLabels, format) : null;
    const content = raw || (rendered ? escBytesToBase64(new Uint8Array(await rendered.arrayBuffer())) : '');
    const contentChecksum = await sha256(raw || rendered!);
    const row = await audit({ kind, format: kind === 'shipment_manifest' ? 'pdf' : format, count: kind === 'shipment_manifest' ? 1 : chosenLabels.length, checksum: contentChecksum, refs: reprintRefs || chosenLabels.map((label) => label.id), ssccs: reprintSsccs || chosenLabels.map((label) => String(label.metadata?.sscc || '')), status: reprintReason ? 'reprinted' : 'generated', reprintReason });
    let statusRecorded = false;
    try {
      const response = await fetch('http://127.0.0.1:17832/api/print', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: row.request_id, format: kind === 'shipment_manifest' ? 'pdf' : format.toLowerCase(), content: raw || undefined, content_base64: rendered ? content : undefined, printer: selectedPrinter.printer_name, local_identifier: selectedPrinter.local_identifier || selectedPrinter.windows_queue_name, connection_type: selectedPrinter.connection_type, ip_address: selectedPrinter.ip_address, port: selectedPrinter.port, baud_rate: selectedPrinter.baud_rate, confirmed: true }) });
      const body = await response.json();
      if (!response.ok) {
        const reason = String(body.message || body.error || 'Local printer rejected the job.');
        throw new Error(reason);
      }
      const next = ['printed', 'completed'].includes(String(body.status)) ? 'printed' : ['pending', 'queued'].includes(String(body.status)) ? 'queued' : 'sent_to_printer';
      await setPrintStatus(row, next);
      statusRecorded = true;
      setMessage(`${kind === 'shipment_manifest' ? 'Shipment manifest' : `${chosenLabels.length} pallet labels`} ${next === 'printed' ? 'printed' : 'sent to printer'} on ${selectedPrinter.printer_name}.`);
    } catch (error) {
      const reason = error instanceof TypeError ? 'Local Line Agent is not reachable. Start the agent and retry.' : error instanceof Error ? error.message : 'Printer connection failed.';
      if (!statusRecorded) await setPrintStatus(row, 'failed', reason).catch(() => undefined);
      throw new Error(reason);
    } finally { await loadHistory(shipmentId); }
  };

  async function downloadManifest(formatName: 'pdf' | 'csv') {
    if (!snapshot) return;
    setBusy(true); setMessage('');
    try {
      const stem = shipmentFileStem(snapshot.shipment.number);
      if (formatName === 'csv') {
        const value = shipmentManifestCsv(snapshot);
        await audit({ kind: 'shipment_manifest', format: 'csv', count: 1, checksum: await sha256(value), status: 'downloaded' });
        saveAs(new Blob([value], { type: 'text/csv;charset=utf-8' }), `${stem}.csv`);
      } else {
        const blob = await renderShipmentManifestPdf(shipmentForPdf(snapshot), `${window.location.origin}/dashboard/shipments/${encodeURIComponent(shipmentId)}`);
        await audit({ kind: 'shipment_manifest', format: 'pdf', count: 1, checksum: await sha256(blob), status: 'downloaded' });
        saveAs(blob, `${stem}.pdf`);
      }
      setMessage(`Shipment manifest ${formatName.toUpperCase()} downloaded and recorded.`); await loadHistory(shipmentId);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not download shipment manifest.'); }
    finally { setBusy(false); }
  }
  async function previewManifest() {
    if (!snapshot) return;
    const blob = await renderShipmentManifestPdf(shipmentForPdf(snapshot), `${window.location.origin}/dashboard/shipments/${encodeURIComponent(shipmentId)}`);
    const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function previewLabels(palletIds?: string[]) {
    const labels = labelsFor(palletIds);
    const blob = await renderLabelsAsBlob(labels, 'PDF');
    const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function downloadLabels(palletIds?: string[]) {
    if (!snapshot) return;
    const labels = labelsFor(palletIds);
    if (!labels.length) throw new Error('Select at least one pallet.');
    const blob = await renderLabelsAsBlob(labels, 'PDF');
    const refs = labels.map((label) => label.id);
    const ssccs = labels.map((label) => String(label.metadata?.sscc || ''));
    await audit({ kind: 'pallet_shipping_labels', format: 'pdf', count: labels.length, checksum: await sha256(blob), refs, ssccs, status: 'downloaded' });
    saveAs(blob, `${shipmentFileStem(snapshot.shipment.number)}-pallet-labels.pdf`);
    setMessage(`${labels.length} original pallet labels downloaded. No SSCCs were generated.`); await loadHistory(shipmentId);
  }
  async function printLabels(palletIds?: string[], reason?: string, existingRefs?: string[], existingSsccs?: string[]) {
    const labels = labelsFor(palletIds);
    if (!labels.length) throw new Error('Select at least one pallet.');
    setBusy(true); setMessage('');
    try { await printBlob('pallet_shipping_labels', labels, reason, existingRefs, existingSsccs); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not print pallet labels.'); }
    finally { setBusy(false); }
  }
  async function printManifest(reprintReason?: string) {
    setBusy(true); setMessage('');
    try { await printBlob('shipment_manifest', undefined, reprintReason); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not print shipment manifest.'); }
    finally { setBusy(false); }
  }
  async function reprint(row: PrintManifest) {
    const reason = window.prompt('Reprint reason (required):')?.trim();
    if (!reason) return;
    if (row.document_kind === 'shipment_manifest') { await printManifest(reason); return; }
    const refs = row.label_references || [];
    const ssccs = row.identifier_references || [];
    const byId = new Map((snapshot?.pallets || []).map((pallet) => [pallet.id, pallet.sscc]));
    if (!refs.length || refs.length !== ssccs.length || refs.some((id, index) => byId.get(id) !== ssccs[index])) { setMessage('Original pallet IDs and SSCCs could not be verified from this shipment snapshot.'); return; }
    await printLabels(refs, reason, refs, ssccs);
  }
  async function confirmPrinted(row: PrintManifest) {
    setBusy(true); setMessage('');
    try { await setPrintStatus(row, 'printed'); setMessage('Print status recorded as printed.'); await loadHistory(shipmentId); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not record the print status.'); }
    finally { setBusy(false); }
  }

  return <Card className="border-blue-200">
    <CardHeader><CardTitle>Shipment manifests and pallet labels</CardTitle><CardDescription>Print Center uses each shipment’s immutable content snapshot and the original pallet SSCCs.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
      <div className="grid gap-4 md:grid-cols-3">
        <div><Label htmlFor="shipment-document-select">Shipment</Label><select id="shipment-document-select" className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={shipmentId} onChange={(event) => setShipmentId(event.target.value)}><option value="">Select shipment</option>{shipments.map((row) => <option key={row.id} value={row.id}>{row.shipment_number} · {row.destination_name}</option>)}</select></div>
        <div><Label htmlFor="shipment-document-printer">Printer profile</Label><select id="shipment-document-printer" className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={printerId} onChange={(event) => setPrinterId(event.target.value)}><option value="">Select active printer</option>{printers.filter((printer) => (!printer.plant_id || printer.plant_id === plantId) && (!printer.production_line_id || printer.production_line_id === lineId)).map((printer) => <option key={printer.id} value={printer.id}>{printer.printer_name} · {printer.model || printer.connection_type}</option>)}</select></div>
        <div><Label htmlFor="shipment-label-format">Pallet label format</Label><select id="shipment-label-format" className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={format} onChange={(event) => setFormat(event.target.value as PrintableFormat)}><option value="PDF">PDF</option><option value="ZPL">ZPL</option><option value="EPL">EPL</option></select></div>
      </div>
      {snapshot ? <>
        <div className="rounded-md bg-slate-50 p-3 text-sm"><strong>{snapshot.shipment.number}</strong> · {snapshot.shipment.date} · {snapshot.counts.pallets} pallets · {snapshot.counts.cartons} cartons · {snapshot.counts.boxes} boxes · {snapshot.counts.units} units<div className="mt-1">From {snapshot.sender.name} · To {snapshot.receiver.name} · GLN {snapshot.receiver.gln || '—'}</div></div>
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => void previewManifest().catch((error) => setMessage(error.message))}>Preview Manifest</Button><Button variant="outline" disabled={busy} onClick={() => void downloadManifest('pdf')}>Download Manifest PDF</Button><Button variant="outline" disabled={busy} onClick={() => void downloadManifest('csv')}>Download Manifest CSV</Button><Button variant="outline" disabled={busy || !printerId} onClick={() => void printManifest()}>Print Manifest</Button></div>
        <div className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><Label>Pallet SSCCs</Label><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => void previewLabels()}>Preview All Labels</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void downloadLabels()}>Download Labels</Button><Button size="sm" variant="outline" disabled={busy || !printerId} onClick={() => void printLabels()}>Print All</Button><Button size="sm" disabled={busy || !printerId || !selectedPalletIds.length} onClick={() => void printLabels(selectedPalletIds)}>Print Selected</Button><Button size="sm" variant="outline" disabled={busy || !selectedPalletIds.length} onClick={() => void downloadLabels(selectedPalletIds)}>Download Selected</Button></div></div>
          {snapshot.pallets.map((pallet) => <label key={pallet.id} className="flex flex-wrap items-center gap-3 rounded border p-2 text-sm"><input type="checkbox" checked={selectedPalletIds.includes(pallet.id)} onChange={() => setSelectedPalletIds((old) => old.includes(pallet.id) ? old.filter((id) => id !== pallet.id) : [...old, pallet.id])} /><span className="font-mono">{pallet.sscc}</span><span>Pallet {pallet.sequence} of {snapshot.counts.pallets}</span><span className="text-gray-500">{pallet.counts.cartons} cartons · {pallet.counts.boxes} boxes · {pallet.counts.units} units</span><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={(event) => { event.preventDefault(); void previewLabels([pallet.id]).catch((error) => setMessage(error.message)); }}>Preview</Button></label>)}
        </div>
      </> : <p className="text-sm text-muted-foreground">Select a shipment to load its document snapshot.</p>}
      <div className="overflow-x-auto"><h3 className="mb-2 font-medium">Shipment print history</h3><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Time</th><th className="p-2">Document</th><th className="p-2">Version / count</th><th className="p-2">Printer / status</th><th className="p-2">Action</th></tr></thead><tbody>{history.map((row) => <tr className="border-b" key={row.id}><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2">{row.document_kind === 'shipment_manifest' ? 'Shipment manifest' : 'Pallet labels'} · {row.format.toUpperCase()}</td><td className="p-2">v{row.shipment_document_version} · {row.item_count}</td><td className="p-2">{row.printer_name || 'Download'} · {row.status}{row.reprint_reason ? <div className="text-xs">Reason: {row.reprint_reason}</div> : null}</td><td className="p-2"><div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy || !printerId} onClick={() => void reprint(row)}>Reprint</Button>{['generated','reprinted','queued','sent_to_printer'].includes(row.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void confirmPrinted(row)}>Mark printed</Button>}</div></td></tr>)}</tbody></table>{!history.length && <p className="py-3 text-sm text-muted-foreground">No shipment document jobs recorded yet.</p>}</div>
    </CardContent>
  </Card>;
}
