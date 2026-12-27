'use client';
import { useEffect, useState } from 'react';
import { saveAs } from 'file-saver';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { exportLabels, renderLabelsAsBlob, renderRawLabels, type LabelData } from '@/lib/labelExporter';
import { createIdempotencyKey } from '@/lib/http/idempotencyKey';
import { createReprintLabel, type PrintLevel } from '@/lib/printCenter/selection';
import { getPrintAgentState, type PrintAgentState } from '@/lib/printCenter/printer';

type PrintFormat = 'PDF' | 'PNG' | 'JPG' | 'ZPL' | 'EPL' | 'CSV' | 'TXT';
type PrintSku = { id: string | null; sku_code: string; sku_name: string };
type PrintBatch = { sku_code: string; batch: string; gtin: string | null; expiry: string | null; available_by_level: Record<PrintLevel, number> };
type Plant = { id:string; name:string };
type AgentState = 'checking' | PrintAgentState;
const esc = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

async function recordManifest(input: { format: PrintFormat; count: number; batchId?: string | null; template: string; checksum: string; status?: 'reprinted'; skuCode?: string; batch?: string; level?: PrintLevel; generationBatchIds?: string[]; gtin?: string; references?: string[]; printerId?: string; printerName?: string; productionLine?: string; plantId?: string }) {
  const requestId = createIdempotencyKey();
  const response = await fetch('/api/print/manifests', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, format: input.format.toLowerCase(), item_count: input.count, generation_batch_id: input.batchId || null, generation_batch_ids: input.generationBatchIds, sku_code: input.skuCode, product_batch: input.batch, packaging_level: input.level, template_key: input.template, checksum_sha256: input.checksum, status: input.status, gtin:input.gtin, label_references:input.references, printer_profile_id:input.printerId, printer_name:input.printerName, production_line:input.productionLine, plant_id:input.plantId, device_label:navigator.userAgent.slice(0,120) }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Could not record print manifest');
  return body.item;
}

async function hashText(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function blobToBase64(blob: Blob) { const bytes = new Uint8Array(await blob.arrayBuffer()); let binary=''; for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i, i+0x8000)); return btoa(binary); }

export default function PrintCenterPage() {
  const [manifests, setManifests] = useState<any[]>([]); const [dispositions, setDispositions] = useState<any[]>([]);
  const [serial, setSerial] = useState(''); const [reason, setReason] = useState(''); const [disposition, setDisposition] = useState('reprint_requested');
  const [reprintLevel, setReprintLevel] = useState<PrintLevel>('unit');
  const [format, setFormat] = useState<PrintFormat>('PDF'); const [skus, setSkus] = useState<PrintSku[]>([]); const [skuCode, setSkuCode] = useState(''); const [batches, setBatches] = useState<PrintBatch[]>([]); const [batch, setBatch] = useState(''); const [level, setLevel] = useState<PrintLevel>('unit'); const [quantity, setQuantity] = useState('1'); const [catalogBusy, setCatalogBusy] = useState(false);
  const [template, setTemplate] = useState('standard-unit'); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const [generationBatchId, setGenerationBatchId] = useState(''); const [agentRunning, setAgentRunning] = useState(false); const [agentState, setAgentState] = useState<AgentState>('checking'); const [printers, setPrinters] = useState<any[]>([]); const [profiles, setProfiles] = useState<any[]>([]); const [printerId, setPrinterId] = useState(''); const [productionLine, setProductionLine] = useState('');
  const [plants, setPlants] = useState<Plant[]>([]); const [plantId, setPlantId] = useState('');
  const [manualPrinter, setManualPrinter] = useState({ brand:'', model:'', printer_name:'', connection_type:'ethernet', ip_address:'', port:'9100', baud_rate:'9600', supported_format:'ZPL', production_line:'', local_identifier:'' });
  const selectedSku = skus.find((sku) => sku.sku_code.toUpperCase() === skuCode.toUpperCase());
  const batchOptions = [...new Map(batches.map((item) => [item.batch.toUpperCase(), item])).values()];
  const selectedBatch = batchOptions.find((item) => item.batch.toUpperCase() === batch.toUpperCase());
  const available = selectedBatch?.available_by_level[level] || 0;
  async function refresh() { const [a, b] = await Promise.all([fetch('/api/print/manifests', { cache: 'no-store' }).then((r) => r.json()), fetch('/api/print/dispositions', { cache: 'no-store' }).then((r) => r.json())]); setManifests(a.items || []); setDispositions(b.items || []); }
  useEffect(() => { refresh().catch(() => setMessage('Could not load print history.')); fetch('/api/print/options', { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKUs'); setSkus(body.items || []); const query = new URLSearchParams(window.location.search); if (query.get('sku_code')) setSkuCode(query.get('sku_code')!); if (query.get('batch')) setBatch(query.get('batch')!); if (query.get('level')) setLevel(query.get('level') as PrintLevel); if (query.get('quantity')) setQuantity(query.get('quantity')!); if (query.get('generation_batch_id')) setGenerationBatchId(query.get('generation_batch_id')!); }).catch(() => setMessage('Could not load company SKUs.')); loadPrinters(); }, []);
  async function loadPrinters() {
    setAgentState('checking'); setMessage('');
    let healthResponded = false;
    try {
      const health = await fetch('http://127.0.0.1:17832/api/health', { cache:'no-store' });
      healthResponded = true;
      if (!health.ok) throw new Error(`Agent health check returned HTTP ${health.status}`);
      const healthBody = await health.json();
      if (healthBody.status !== 'online' && healthBody.running !== true) throw new Error('Agent health response was invalid');
      setAgentRunning(true); setAgentState('online');
      const response = await fetch('http://127.0.0.1:17832/api/printers', { cache:'no-store' });
      if (!response.ok) throw new Error(`Printer discovery returned HTTP ${response.status}`);
      const found = await response.json();
      const items = Array.isArray(found.items) ? found.items : [];
      setPrinters(items);
      setAgentState(getPrintAgentState(true, items.length));
    } catch (error) {
      setAgentRunning(false); setPrinters([]);
      const status: AgentState = healthResponded ? 'connection-failed' : 'offline';
      setAgentState(getPrintAgentState(false, 0, status === 'connection-failed'));
      setMessage(status === 'offline'
        ? 'Local Print Agent is offline or blocked by CORS. Check that it is running and RXTRACE_PRINT_AGENT_ORIGINS includes this web app origin.'
        : (error instanceof Error ? error.message : 'Local Print Agent connection failed.'));
    }
    try { const response = await fetch('/api/print/printers', { cache:'no-store' }); const body = await response.json(); if (response.ok) setProfiles(body.items || []); } catch { /* profile list is optional until configured */ }
    try { const response = await fetch('/api/print/plants', { cache:'no-store' }); const body = await response.json(); if (response.ok) setPlants(body.items || []); } catch { /* plants are optional for companies without plant setup */ }
  }
  async function testSelectedPrinter() {
    setBusy(true); setMessage('');
    try {
      const profile = profiles.find((item) => item.id === printerId);
      const detected = printers.find((item) => item.name === printerId);
      if (!agentRunning) throw new Error('Local Print Agent is offline. Refresh/detect printers after starting it.');
      if (!profile && !detected) throw new Error('Choose a detected or configured printer first.');
      const response = await fetch('http://127.0.0.1:17832/test-connection', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ connection_type:profile?.connection_type || detected?.type || 'windows', printer_name:profile?.printer_name || detected?.name, local_identifier:profile?.local_identifier || detected?.connection_identifier || detected?.identifier, ip_address:profile?.ip_address, port:profile?.port }) });
      const result = await response.json();
      if (!response.ok || result.connected !== true) { setAgentState('connection-failed'); throw new Error(result.message || result.error || 'Printer connection failed. Check its status and connection settings.'); }
      setAgentState('detected'); setMessage(`Connection successful: ${profile?.printer_name || detected?.name}.`);
    } catch (error) { setAgentState('connection-failed'); setMessage(error instanceof Error ? error.message : 'Printer connection failed.'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!skuCode) { setBatches([]); setBatch(''); return; }
    let active = true; setCatalogBusy(true); if (!generationBatchId) { setBatch(''); setQuantity('1'); }
    fetch(`/api/print/options?sku_code=${encodeURIComponent(skuCode)}${generationBatchId ? `&generation_batch_id=${encodeURIComponent(generationBatchId)}` : ''}`, { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKU batches'); if (active) setBatches(body.items || []); }).catch((error) => { if (active) setMessage(error instanceof Error ? error.message : 'Could not load SKU batches'); }).finally(() => { if (active) setCatalogBusy(false); });
    return () => { active = false; };
  }, [skuCode, generationBatchId]);
  useEffect(() => { if (available > 0) setQuantity((current) => String(Math.min(Math.max(Number(current) || 1, 1), available))); else setQuantity('1'); }, [batch, level, available]);

  async function exportBatch() {
    setBusy(true); setMessage('');
    try {
      if (!skuCode || !batch.trim() || !selectedBatch) throw new Error('Select an SKU and batch first.');
      const count = Number(quantity);
      if (!Number.isInteger(count) || count < 1 || count > available) throw new Error(`Choose a quantity from 1 to ${available} accepted labels.`);
      const response = await fetch(`/api/print/labels?sku_code=${encodeURIComponent(skuCode)}&batch=${encodeURIComponent(batch.trim())}&level=${level}&quantity=${count}${generationBatchId ? `&generation_batch_id=${encodeURIComponent(generationBatchId)}` : ''}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not load print batch');
      const items = body.items || [];
      const canonical = JSON.stringify(items.map((item: any) => ({ id: item.id, payload: item.payload, serial: item.serial, gtin: item.gtin, batch: item.batch })));
      const checksum = await hashText(canonical);
      const labels: LabelData[] = items.map((item: any) => ({ id: String(item.id), payload: String(item.payload || ''), codeType: level === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText: `${selectedSku?.sku_name || skuCode} (${skuCode})\nGTIN ${item.gtin || selectedBatch?.gtin || ''}\nBatch ${item.batch || batch}  Expiry ${item.expiry || selectedBatch?.expiry || ''}\n${level === 'unit' ? 'Serial' : `SSCC · ${level} · ${item.packaging_quantity || 0} ${level === 'box' ? 'units' : level === 'carton' ? 'boxes' : 'cartons'}`} ${item.serial}`, metadata: { packagingLevel:level, product:selectedSku?.sku_name || skuCode, gtin:item.gtin || selectedBatch?.gtin || '', batch:item.batch || batch, expiry:item.expiry || selectedBatch?.expiry || '', packageQuantity:item.packaging_quantity || (level === 'unit' ? 1 : 0), serial:item.serial } }));
      if (format === 'CSV' || format === 'TXT') saveAs(new Blob([renderRawLabels(labels, format)], { type:format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      else await exportLabels(labels, format, `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      const manifest = await recordManifest({ format, count: items.length, batchId: body.selection?.generation_batch_ids?.length === 1 ? body.selection.generation_batch_ids[0] : null, generationBatchIds: body.selection?.generation_batch_ids || [], skuCode: body.selection?.sku_code || skuCode, batch: body.selection?.batch || batch, level, template, checksum, gtin:body.selection?.gtin || selectedBatch?.gtin || '', references:items.map((item:any)=>String(item.id)), plantId:plantId || undefined, productionLine:productionLine || undefined });
      setMessage(`Downloaded ${items.length} ${level} label(s). Manifest ${manifest.id} is recorded as generated.`);
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not export print batch'); }
    finally { setBusy(false); }
  }

  async function sendToPrinter() {
    setBusy(true); setMessage('');
    let manifest: any = null;
    try {
      const profile = profiles.find((item) => item.id === printerId);
      const detected = printers.find((item) => item.name === printerId);
      if (!agentRunning) throw new Error('Local Print Agent is not running. Start the agent and retry, or download the label file.');
      if (!profile && !detected) throw new Error('Select a detected or configured printer first.');
      if (profile?.supported_formats?.length && !profile.supported_formats.includes(format.toLowerCase())) throw new Error(`${profile.printer_name} does not advertise ${format} support. Choose a supported format or another printer.`);
      if (!skuCode || !selectedBatch) throw new Error('Select an SKU and batch first.');
      const count = Number(quantity);
      if (!Number.isInteger(count) || count < 1 || count > available) throw new Error(`Choose a quantity from 1 to ${available} accepted labels.`);
      const response = await fetch(`/api/print/labels?sku_code=${encodeURIComponent(skuCode)}&batch=${encodeURIComponent(batch)}&level=${level}&quantity=${count}${generationBatchId ? `&generation_batch_id=${encodeURIComponent(generationBatchId)}` : ''}`, { cache:'no-store' });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load accepted labels');
      const labels: LabelData[] = (body.items || []).map((item: any) => ({ id:String(item.id), payload:String(item.payload || ''), codeType:level === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText:`${selectedSku?.sku_name || skuCode} (${skuCode})\nGTIN ${item.gtin || selectedBatch?.gtin || ''}\nBatch ${item.batch || batch}  Expiry ${item.expiry || selectedBatch?.expiry || ''}\n${level === 'unit' ? `Serial ${item.serial}` : `SSCC ${item.serial} · ${level} · ${item.packaging_quantity || 0} ${level === 'box' ? 'units' : level === 'carton' ? 'boxes' : 'cartons'}`}`, metadata:{ packagingLevel:level, product:selectedSku?.sku_name || skuCode, gtin:item.gtin || selectedBatch?.gtin || '', batch:item.batch || batch, expiry:item.expiry || selectedBatch?.expiry || '', packageQuantity:item.packaging_quantity || (level === 'unit' ? 1 : 0), serial:item.serial } }));
      if (!labels.length) throw new Error(`No printable ${level} labels exist for this SKU and batch.`);
      const content = ['ZPL','EPL','TXT','CSV'].includes(format) ? renderRawLabels(labels, format as 'ZPL'|'EPL'|'TXT'|'CSV') : await blobToBase64(await renderLabelsAsBlob(labels, format as 'PDF'|'PNG'|'JPG'));
      const checksum = await hashText(JSON.stringify(labels));
      manifest = await recordManifest({ format, count:labels.length, batchId:body.selection?.generation_batch_ids?.length === 1 ? body.selection.generation_batch_ids[0] : null, generationBatchIds:body.selection?.generation_batch_ids || [], skuCode, batch, level, template, checksum, gtin:body.selection?.gtin || selectedBatch?.gtin || '', references:labels.map((item) => item.id), printerId:profile?.id, printerName:profile?.printer_name || detected?.name, productionLine:profile?.production_line || productionLine, plantId:profile?.plant_id || plantId || undefined });
      const stateId = createIdempotencyKey();
      const sentResponse = await fetch(`/api/print/manifests/${encodeURIComponent(manifest.id)}/status`, { method:'POST', headers:{ 'Content-Type':'application/json','Idempotency-Key':stateId }, body:JSON.stringify({ status:'sent_to_printer', request_id:stateId }) });
      if (!sentResponse.ok) throw new Error('Print manifest was created, but its sent status could not be recorded. Retry from Print History.');
      const agentResponse = await fetch('http://127.0.0.1:17832/print', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ format:format.toLowerCase(), content: ['PDF','PNG','JPG'].includes(format) ? undefined : content, content_base64:['PDF','PNG','JPG'].includes(format) ? content : undefined, printer:profile?.printer_name || detected?.name, local_identifier:profile?.local_identifier || detected?.identifier, connection_type:profile?.connection_type || 'windows', ip_address:profile?.ip_address, port:profile?.port, baud_rate:profile?.baud_rate, confirmed:true }) });
      const agentBody = await agentResponse.json();
      if (!agentResponse.ok) {
        setAgentState('connection-failed');
        if (profile) await fetch('/api/print/printers',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:profile.id,last_connection_status:'failed'})});
        const failedId = createIdempotencyKey(); await fetch(`/api/print/manifests/${encodeURIComponent(manifest.id)}/status`, { method:'POST', headers:{'Content-Type':'application/json','Idempotency-Key':failedId}, body:JSON.stringify({status:'failed',request_id:failedId,reason:agentBody.error || 'Local print agent failed'}) });
        throw new Error(agentBody.error || 'Printer rejected the job. You can retry or select another printer.');
      }
      const printedId = createIdempotencyKey(); const printedResponse = await fetch(`/api/print/manifests/${encodeURIComponent(manifest.id)}/status`, { method:'POST', headers:{'Content-Type':'application/json','Idempotency-Key':printedId}, body:JSON.stringify({status:'printed',request_id:printedId}) });
      if (!printedResponse.ok) throw new Error('Printer accepted the job, but printed status could not be recorded. Reconcile it from Print History.');
      if (profile) await fetch('/api/print/printers',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:profile.id,last_connection_status:'connected'})});
      setMessage(`Sent ${labels.length} ${level} labels to ${profile?.printer_name || detected?.name}. Manifest ${manifest.id} recorded.`); await refresh();
    } catch (error) { if (manifest) setAgentState('connection-failed'); setMessage(error instanceof Error ? error.message : 'Could not send print job'); }
    finally { setBusy(false); }
  }

  async function addManualPrinter() {
    setBusy(true); setMessage('');
    try {
      const test = await fetch('http://127.0.0.1:17832/test-connection', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ connection_type:manualPrinter.connection_type, ip_address:manualPrinter.ip_address, port:Number(manualPrinter.port), printer_name:manualPrinter.printer_name, local_identifier:manualPrinter.local_identifier }) });
      const testBody = await test.json(); if (!test.ok || !testBody.connected) throw new Error(testBody.message || 'Printer connection test failed. Check the connection details.');
      if (!window.confirm(`Connection test passed. Save ${manualPrinter.printer_name} as an active printer profile?`)) { setMessage('Connection test passed; profile was not saved.'); return; }
      const response = await fetch('/api/print/printers', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ...manualPrinter, plant_id:plantId || null, port:manualPrinter.port ? Number(manualPrinter.port) : null, baud_rate:Number(manualPrinter.baud_rate), supported_formats:[manualPrinter.supported_format], local_identifier:manualPrinter.local_identifier, connection_tested:true, confirmed:true }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not save printer profile');
      setMessage(`Printer profile ${body.item.printer_name} saved after a successful connection test.`); setManualPrinter({ brand:'',model:'',printer_name:'',connection_type:'ethernet',ip_address:'',port:'9100',baud_rate:'9600',supported_format:'ZPL',production_line:'',local_identifier:'' }); await loadPrinters();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not configure printer'); }
    finally { setBusy(false); }
  }

  async function recordDisposition() {
    setBusy(true); setMessage('');
    try {
      let label: any = null;
      if (disposition === 'reprint_requested') {
        const lookup = await fetch(`/api/print/labels?serial=${encodeURIComponent(serial)}&level=${reprintLevel}`, { cache: 'no-store' }); const found = await lookup.json();
        if (!lookup.ok) throw new Error(found.error || 'Label not found'); label = found.item;
        const original = createReprintLabel({ id: label.id, serial: label.serial, payload: label.payload });
        const data: LabelData = { id: original.id, payload: original.payload, codeType: reprintLevel === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText: `${selectedSku?.sku_name || skuCode || 'Product'} (${skuCode})\nGTIN ${label.gtin || ''}\nBatch ${label.batch || ''}  Expiry ${label.expiry || ''}\n${reprintLevel === 'unit' ? 'Serial' : `SSCC · ${reprintLevel}`} ${original.serial}`, metadata:{packagingLevel:reprintLevel,product:selectedSku?.sku_name || skuCode || '',gtin:label.gtin || '',batch:label.batch || '',expiry:label.expiry || '',serial:original.serial} };
        if (format === 'CSV' || format === 'TXT') {
          saveAs(new Blob([renderRawLabels([data],format)], { type: format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `reprint_${serial}.${format.toLowerCase()}`);
        } else await exportLabels([data], format, `reprint_${serial}.${format.toLowerCase()}`);
        await recordManifest({ format, count: 1, batchId: label.generation_batch_id || null, template, checksum: await hashText(JSON.stringify(data)), status: 'reprinted', skuCode, batch:label.batch || batch, level:reprintLevel, gtin:label.gtin || '' , references:[label.id] });
      }
      if (reprintLevel === 'unit') { const res = await fetch('/api/print/dispositions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serial, reason, disposition }) }); const out = await res.json(); if (!res.ok) throw new Error(out.error || 'Could not save disposition'); }
      else if (disposition !== 'reprint_requested') throw new Error('Record SSCC damaged or rejected status from its print manifest in Print History.');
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
    <Card><CardHeader><CardTitle>Batch print</CardTitle><CardDescription>Select generated labels by SKU and batch. This workflow resolves the internal generation record and reuses its identifiers.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-3"><div><Label>SKU</Label><Select value={skuCode} onValueChange={(value) => { setSkuCode(value); setGenerationBatchId(''); }}><SelectTrigger><SelectValue placeholder="Select SKU" /></SelectTrigger><SelectContent>{skus.map((item) => <SelectItem key={item.sku_code} value={item.sku_code}>{item.sku_name} · {item.sku_code}</SelectItem>)}</SelectContent></Select></div><div><Label>Batch</Label><Select value={batch} onValueChange={(value) => { setBatch(value); setGenerationBatchId(''); }} disabled={!skuCode || catalogBusy}><SelectTrigger><SelectValue placeholder={catalogBusy ? 'Loading batches…' : 'Select batch'} /></SelectTrigger><SelectContent>{batchOptions.map((item) => <SelectItem key={`${item.batch}-${item.gtin}-${item.expiry}`} value={item.batch}>{item.batch}</SelectItem>)}</SelectContent></Select></div><div><Label>Packaging level</Label><Select value={level} onValueChange={(value: string) => setLevel(value as PrintLevel)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['unit','box','carton','pallet'] as PrintLevel[]).map((item) => <SelectItem key={item} value={item}>{item[0].toUpperCase()+item.slice(1)}</SelectItem>)}</SelectContent></Select></div><div><Label>Template</Label><Select value={template} onValueChange={setTemplate}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="standard-unit">Standard unit</SelectItem><SelectItem value="compact-sscc">Compact SSCC</SelectItem><SelectItem value="warehouse">Warehouse</SelectItem></SelectContent></Select></div><div><Label>Output format</Label><Select value={format} onValueChange={(value: string) => setFormat(value as PrintFormat)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(['PDF','PNG','JPG','ZPL','EPL','CSV','TXT'] as PrintFormat[]).map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div><div><Label>Quantity · {available} accepted available</Label><Input type="number" min={1} max={available} value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={!selectedBatch || available < 1} /></div><div><Label>Plant</Label><Select value={plantId || 'none'} onValueChange={(value) => setPlantId(value === 'none' ? '' : value)}><SelectTrigger><SelectValue placeholder="Select plant"/></SelectTrigger><SelectContent><SelectItem value="none">No plant</SelectItem>{plants.map((item)=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div><div><Label>Printer profile / detected printer</Label><Select value={printerId} onValueChange={setPrinterId}><SelectTrigger><SelectValue placeholder="Choose printer" /></SelectTrigger><SelectContent>{profiles.map((item) => <SelectItem key={item.id} value={item.id}>{item.printer_name} · {item.model || item.connection_type} · {item.last_connection_status}</SelectItem>)}{printers.map((item) => <SelectItem key={`detected-${item.name}`} value={item.name}>{item.name} · {item.model} · {item.status}</SelectItem>)}</SelectContent></Select></div><div><Label>Production line</Label><Input value={productionLine} onChange={(event) => setProductionLine(event.target.value)} placeholder="Line name" /></div><div className="flex items-end gap-2 text-sm">Local Print Agent: <strong>{agentState === 'checking' ? 'Checking…' : agentState === 'online' ? 'Agent online · checking printers' : agentState === 'offline' ? 'Agent offline' : agentState === 'no-printers' ? 'No printers found' : agentState === 'connection-failed' ? 'Connection failed' : 'Printer detected'}</strong><Button variant="outline" size="sm" onClick={() => void loadPrinters()}>Refresh / Detect Printers</Button></div>{printers.length > 0 && <div className="md:col-span-3 rounded-md border p-3 text-sm"><div className="font-medium">Detected printers</div>{printers.map((item) => <div key={item.name}>{item.name} · {item.model || 'Unknown model'} · {item.type || 'Unknown type'} · {item.status} · {Array.isArray(item.supported_formats) ? item.supported_formats.join(', ').toUpperCase() : ''} · {item.connection_identifier || item.identifier || '—'}</div>)}</div>}{selectedBatch && <div className="md:col-span-3 rounded-md border p-3 text-sm"><div><strong>{selectedSku?.sku_name || selectedBatch.sku_code}</strong> · SKU {selectedBatch.sku_code}</div><div>GTIN {selectedBatch.gtin || '—'} · Batch {selectedBatch.batch} · Expiry {selectedBatch.expiry || '—'}</div>{available < 1 && <p className="mt-2 text-amber-700">No printable {level} labels exist for this selection.</p>}</div>}{skuCode && !catalogBusy && !batches.length && <p className="md:col-span-3 text-sm text-amber-700">No accepted label batches exist for this SKU.</p>}{!printers.length && <p className="md:col-span-3 text-sm text-muted-foreground">Printer output is unavailable while the agent or printer is offline. Download Label remains available.</p>}<div className="md:col-span-3 flex flex-wrap gap-3"><Button disabled={busy || !selectedBatch || available < 1 || Number(quantity) < 1 || Number(quantity) > available} onClick={() => void exportBatch()}>{busy ? 'Preparing file…' : 'Download complete labels'}</Button><Button variant="outline" disabled={busy || !selectedBatch || available < 1 || Number(quantity) < 1 || Number(quantity) > available || !printerId} onClick={() => void sendToPrinter()}>Print selected labels</Button><Button variant="outline" disabled={busy || !printerId || !agentRunning} onClick={() => void testSelectedPrinter()}>Test selected connection</Button></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Local Print Agent and printer setup</CardTitle><CardDescription>Detected Windows queues and explicitly configured network printers are shown above. Manual profiles are saved after a successful connection test and operator confirmation.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-4"><Input aria-label="Brand" placeholder="Brand" value={manualPrinter.brand} onChange={(e) => setManualPrinter({...manualPrinter,brand:e.target.value})}/><Input aria-label="Model" placeholder="Model" value={manualPrinter.model} onChange={(e) => setManualPrinter({...manualPrinter,model:e.target.value})}/><Input aria-label="Printer name" placeholder="Printer name" value={manualPrinter.printer_name} onChange={(e) => setManualPrinter({...manualPrinter,printer_name:e.target.value})}/><Select value={manualPrinter.connection_type} onValueChange={(value) => setManualPrinter({...manualPrinter,connection_type:value})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="ethernet">Ethernet</SelectItem><SelectItem value="usb">USB</SelectItem><SelectItem value="rs232">RS-232</SelectItem></SelectContent></Select><Input aria-label="IP address" placeholder="IP address" value={manualPrinter.ip_address} onChange={(e) => setManualPrinter({...manualPrinter,ip_address:e.target.value})}/><Input aria-label="Port" placeholder="Port" value={manualPrinter.port} onChange={(e) => setManualPrinter({...manualPrinter,port:e.target.value})}/><Input aria-label="Baud rate" placeholder="Baud rate" value={manualPrinter.baud_rate} onChange={(e) => setManualPrinter({...manualPrinter,baud_rate:e.target.value})}/><Input aria-label="Device identifier" placeholder="Windows queue or COM port" value={manualPrinter.local_identifier} onChange={(e) => setManualPrinter({...manualPrinter,local_identifier:e.target.value})}/><Input aria-label="Production line" placeholder="Production line" value={manualPrinter.production_line} onChange={(e) => setManualPrinter({...manualPrinter,production_line:e.target.value})}/><Select value={manualPrinter.supported_format} onValueChange={(value) => setManualPrinter({...manualPrinter,supported_format:value})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{(['ZPL','EPL','PDF','PNG','JPG','TXT','CSV']).map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select><Button disabled={busy || !manualPrinter.printer_name || !manualPrinter.production_line || !agentRunning} onClick={() => void addManualPrinter()}>Test connection</Button></CardContent></Card>
    <Card><CardHeader><CardTitle>Reprint, reject or damage</CardTitle><CardDescription>Every disposition requires a reason. Reprints reuse the original serial and record a manifest.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-4"><div><Label>Existing serial or SSCC</Label><Input value={serial} onChange={(event) => setSerial(event.target.value)} /></div><div><Label>Packaging level</Label><Select value={reprintLevel} onValueChange={(value:string)=>setReprintLevel(value as PrintLevel)}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{(['unit','box','carton','pallet'] as PrintLevel[]).map((item)=><SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div><div><Label>Disposition</Label><Select value={disposition} onValueChange={setDisposition}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="reprint_requested">Reprint</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="damaged">Damaged</SelectItem><SelectItem value="voided">Voided</SelectItem></SelectContent></Select></div><div><Label>Reason</Label><Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></div><div className="flex items-end"><Button disabled={busy || !serial.trim() || !reason.trim()} onClick={() => void recordDisposition()}>{disposition === 'reprint_requested' ? 'Export reprint' : 'Record disposition'}</Button></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Print and disposition history</CardTitle><CardDescription>{manifests.length} manifest(s) · {dispositions.length} disposition(s)</CardDescription></CardHeader><CardContent className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Created</th><th className="p-2">Format / template</th><th className="p-2">Items / serial</th><th className="p-2">Status / reason</th><th className="p-2">Request / actions</th></tr></thead><tbody>{manifests.map((row) => <tr key={`m-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2 uppercase">{row.format} · {row.template_key || '—'}</td><td className="p-2">{row.item_count}</td><td className="p-2"><div>{row.status}</div>{(row.events || []).map((event: any) => <div className="text-xs text-gray-500" key={event.id}>{event.status} · {event.reason || 'confirmed'} · {new Date(event.event_time).toLocaleString()}</div>)}</td><td className="p-2"><div className="font-mono text-xs">{row.request_id || '—'}</div><div className="mt-2 flex flex-wrap gap-1">{['generated','reprinted','sent_to_printer'].includes(row.status) && <><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'printed')}>Mark printed</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'damaged')}>Damaged</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void markManifest(row, 'rejected')}>Rejected</Button></>}</div></td></tr>)}{dispositions.map((row) => <tr key={`d-${row.id}`} className="border-b"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2">{row.disposition}</td><td className="p-2 font-mono">{row.serial}</td><td className="p-2">{row.reason}</td><td className="p-2">—</td></tr>)}</tbody></table>{!manifests.length && !dispositions.length && <p className="py-6 text-sm text-gray-500">No print history recorded yet.</p>}</CardContent></Card></div>;
}
