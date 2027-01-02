'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import { formatUnitLabelDetails } from '@/lib/printCenter/unitLabelDetails';
import { getPrintAgentState, type PrintAgentState } from '@/lib/printCenter/printer';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';
import ShipmentDocumentsPanel from '@/components/shipments/ShipmentDocumentsPanel';

type PrintFormat = 'PDF' | 'PNG' | 'JPG' | 'ZPL' | 'EPL' | 'CSV' | 'TXT';
type PrintSku = { id: string | null; sku_code: string; sku_name: string };
type PrintBatch = { sku_code: string; batch: string; gtin: string | null; mfd?: string | null; expiry: string | null; mrp?: string | number | null; available_by_level: Record<PrintLevel, number> };
type Plant = { id:string; name:string };
type ProductionLine = { id:string; plant_id:string; name:string };
type BatchRow = { id:string; generation_batch_id:string; batch_kind:'generated'|'imported'; import_session_id:string|null; plant_id:string|null; production_line_id:string|null; sku_name:string; sku_code:string; gtin:string|null; batch:string; mfd?:string|null; expiry:string|null; mrp?:string|number|null; level:PrintLevel; available_quantity:number; generated_at:string; print_status:string; manifest_status:string };
type AgentState = 'checking' | PrintAgentState;
const esc = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

type ManifestInput = { format: PrintFormat; count: number; batchId?: string | null; template: string; checksum: string; status?: 'reprinted'; reason?: string; skuCode?: string; batch?: string; level?: PrintLevel; generationBatchIds?: string[]; gtin?: string; expiry?: string; references?: string[]; identifiers?: string[]; printerId?: string; printerName?: string; printerModel?: string; productionLine?: string; productionLineId?: string; plantId?: string };
async function recordManifest(input: ManifestInput, requestId = createIdempotencyKey()) {
  const response = await fetch('/api/print/manifests', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, format: input.format.toLowerCase(), item_count: input.count, generation_batch_id: input.batchId || null, generation_batch_ids: input.generationBatchIds, sku_code: input.skuCode, product_batch: input.batch, packaging_level: input.level, template_key: input.template, checksum_sha256: input.checksum, status: input.status, reprint_reason: input.reason, gtin:input.gtin, expiry:input.expiry, label_references:input.references, identifier_references:input.identifiers, printer_profile_id:input.printerId, printer_name:input.printerName, printer_model:input.printerModel, production_line:input.productionLine, production_line_id:input.productionLineId, plant_id:input.plantId, device_label:navigator.userAgent.slice(0,120) }) });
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
  const { plants, lines, plantId, lineId: productionLineId } = useOperationalContext();
  const [batchRows, setBatchRows] = useState<BatchRow[]>([]); const [selectedRowId, setSelectedRowId] = useState(''); const [hasMoreRows, setHasMoreRows] = useState(false); const [nextBatchOffset, setNextBatchOffset] = useState(0); const [loadingRows, setLoadingRows] = useState(false);
  const [scope, setScope] = useState(''); const [loadedLabels, setLoadedLabels] = useState<any[]>([]); const [loadedLabelRowId, setLoadedLabelRowId] = useState(''); const syncing = useRef(false);
  const [manualPrinter, setManualPrinter] = useState({ brand:'', model:'', printer_name:'', printer_type:'label', protocol:'', connection_type:'ethernet', ip_address:'', port:'9100', baud_rate:'9600', supported_format:'ZPL', production_line:'', local_identifier:'' });
  const [editingPrinterId, setEditingPrinterId] = useState('');
  const [showPrinterSetup, setShowPrinterSetup] = useState(false);
  const [detailManifestId, setDetailManifestId] = useState('');
  const selectedSku = skus.find((sku) => sku.sku_code.toUpperCase() === skuCode.toUpperCase());
  const batchOptions = [...new Map(batches.map((item) => [item.batch.toUpperCase(), item])).values()];
  const selectedRow = batchRows.find((row) => row.id === selectedRowId);
  const selectedBatch = batchOptions.find((item) => item.batch.toUpperCase() === batch.toUpperCase()) || (selectedRow ? { sku_code:selectedRow.sku_code, batch:selectedRow.batch, gtin:selectedRow.gtin, expiry:selectedRow.expiry, available_by_level:{unit:0,box:0,carton:0,pallet:0,...{[selectedRow.level]:selectedRow.available_quantity}} } : undefined);
  const available = selectedRow?.available_quantity || selectedBatch?.available_by_level[level] || 0;
  const refresh = useCallback(async () => {
    const query = new URLSearchParams();
    if (plantId) query.set('plant_id', plantId);
    if (productionLineId) query.set('production_line_id', productionLineId);
    const suffix = query.size ? `?${query.toString()}` : '';
    const [a, b] = await Promise.all([fetch(`/api/print/manifests${suffix}`, { cache: 'no-store' }).then((r) => r.json()), fetch(`/api/print/dispositions${suffix}`, { cache: 'no-store' }).then((r) => r.json())]);
    setManifests(a.items || []);
    setDispositions(b.items || []);
  }, [plantId, productionLineId]);
  const selectBatchRow = useCallback((row: BatchRow) => {
    setSelectedRowId(row.id); setSkuCode(row.sku_code); setBatch(row.batch); setLevel(row.level);
    setGenerationBatchId(row.generation_batch_id); setQuantity(String(row.available_quantity));
  }, []);
  const loadBatchRows = useCallback(async (offset = 0) => {
    setLoadingRows(true);
    try {
      const params = new URLSearchParams({ offset: String(offset) });
      if (plantId) params.set('plant_id', plantId);
      if (productionLineId) params.set('production_line_id', productionLineId);
      const response = await fetch(`/api/print/batches?${params.toString()}`, { cache:'no-store' });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load generated labels');
      setBatchRows((current) => offset ? [...current, ...(body.items || [])] : body.items || []);
      setHasMoreRows(Boolean(body.has_more));
      setNextBatchOffset(Number(body.next_offset) || 0);
      setScope(`${String(body.scope || '')}:${plantId}:${productionLineId}`);
      if (!offset) {
        const params = new URLSearchParams(window.location.search);
        const preselected = (body.items || []).find((row: BatchRow) => row.generation_batch_id === params.get('generation_batch_id') && row.level === params.get('level'));
        if (preselected) selectBatchRow(preselected);
        else if (params.get('generation_batch_id')) {
          fetch(`/api/print/batches?generation_batch_id=${encodeURIComponent(params.get('generation_batch_id') || '')}`, {cache:'no-store'})
            .then((res)=>res.json()).then((detail)=>{
              const match = (detail.items || []).find((row:BatchRow)=>row.level===params.get('level'));
              if (match) { setBatchRows((current)=>[match,...current]); selectBatchRow(match); }
            }).catch(()=>setMessage('Generated batch could not be loaded.'));
        }
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not load generated labels'); }
    finally { setLoadingRows(false); }
  }, [selectBatchRow, plantId, productionLineId]);
  useEffect(() => {
    if (!selectedRow || !scope) return;
    let active = true;
    const key = `rxtrace:labels:${scope}:${selectedRow.id}`;
    try { const cached = JSON.parse(localStorage.getItem(key) || '[]'); if (active && Array.isArray(cached)) { setLoadedLabels(cached); setLoadedLabelRowId(selectedRow.id); } } catch { /* Cache is optional. */ }
    fetch(`/api/print/labels?sku_code=${encodeURIComponent(selectedRow.sku_code)}&batch=${encodeURIComponent(selectedRow.batch)}&level=${selectedRow.level}&quantity=${selectedRow.available_quantity}&generation_batch_id=${encodeURIComponent(selectedRow.generation_batch_id)}`, { cache:'no-store' })
      .then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body.items || []; })
      .then((items) => { if (!active) return; setLoadedLabels(items); setLoadedLabelRowId(selectedRow.id); try { localStorage.setItem(key, JSON.stringify(items)); } catch { /* Large batches stay in memory. */ } })
      .catch(() => { /* Already loaded labels remain available locally. */ });
    return () => { active = false; };
  }, [selectedRow, scope]);
  const syncLocalQueue = useCallback(async () => {
    if (!scope || syncing.current || !navigator.onLine) return;
    syncing.current = true;
    const key = `rxtrace:print-queue:${scope}`;
    try {
      const jobs: Array<{ requestId:string; input:ManifestInput; status:'pending'|'queued'|'failed'|'downloaded'; reason?:string }> = JSON.parse(localStorage.getItem(key) || '[]');
      while (jobs.length) {
        const job = jobs[0];
        if (job.status === 'pending') {
          if (!agentRunning) break;
          const check = await fetch(`http://127.0.0.1:17832/api/print-status?request_id=${encodeURIComponent(job.requestId)}`);
          if (!check.ok) break;
          const result = await check.json();
          if (result.status !== 'queued') break;
          job.status = 'queued'; localStorage.setItem(key, JSON.stringify(jobs));
        }
        const manifest = await recordManifest(job.input, job.requestId);
        if (job.status !== 'downloaded') {
          const statusId = `${job.requestId}:${job.status}`;
          const response = await fetch(`/api/print/manifests/${encodeURIComponent(manifest.id)}/status`, { method:'POST', headers:{'Content-Type':'application/json','Idempotency-Key':statusId}, body:JSON.stringify({status:job.status,request_id:statusId,reason:job.reason}) });
          if (!response.ok) throw new Error('Manifest synchronization is pending');
        }
        jobs.shift(); localStorage.setItem(key, JSON.stringify(jobs));
      }
      await refresh();
    } catch { /* Keep the queue in order for the next connection. */ }
    finally { syncing.current = false; }
  }, [agentRunning, refresh, scope]);
  useEffect(() => { if (!scope) return; void syncLocalQueue(); const onOnline = () => void syncLocalQueue(); window.addEventListener('online', onOnline); return () => window.removeEventListener('online', onOnline); }, [scope, syncLocalQueue]);
  useEffect(() => { if (!scope) return; try { const cached=JSON.parse(localStorage.getItem(`rxtrace:printers:${scope}`) || '[]'); if (!profiles.length && Array.isArray(cached)) setProfiles(cached); } catch { /* Local profile cache is optional. */ } }, [scope, profiles.length]);
  useEffect(() => { if (!scope || !profiles.length) return; try { localStorage.setItem(`rxtrace:printers:${scope}`,JSON.stringify(profiles)); } catch { /* Local cache is optional. */ } }, [scope,profiles]);
  const loadPrinters = useCallback(async () => {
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
      setMessage('');
    }
    try { const response = await fetch('/api/print/printers', { cache:'no-store' }); const body = await response.json(); if (response.ok) setProfiles(body.items || []); } catch { /* profile list is optional until configured */ }
  }, []);
  useEffect(() => { setPrinterId(''); setSelectedRowId(''); refresh().catch(() => setMessage('Could not load print history.')); void loadBatchRows(); fetch('/api/print/options', { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKUs'); setSkus(body.items || []); }).catch(() => setMessage('Could not load company SKUs.')); loadPrinters(); }, [loadBatchRows, loadPrinters, refresh]);
  async function testSelectedPrinter(selectedPrinterId = printerId) {
    setBusy(true); setMessage('');
    try {
      const profile = profiles.find((item) => item.id === selectedPrinterId);
      const detected = printers.find((item) => item.name === selectedPrinterId);
      if (!agentRunning) throw new Error('Local Print Agent is offline. Refresh/detect printers after starting it.');
      if (!profile && !detected) throw new Error('Choose a detected or configured printer first.');
      if (profile && ['cij','tij'].includes(String(profile.printer_type || '').toLowerCase())) throw new Error('Model protocol required. Use Download Label until a model-specific CIJ/TIJ adapter is installed.');
      const response = await fetch('http://127.0.0.1:17832/api/test-connection', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ connection_type:profile?.connection_type || detected?.type || 'windows', printer_name:profile?.printer_name || detected?.name, local_identifier:profile?.local_identifier || detected?.connection_identifier || detected?.identifier, ip_address:profile?.ip_address, port:profile?.port }) });
      const result = await response.json();
      if (!response.ok || result.connected !== true) { setAgentState('connection-failed'); throw new Error('Connection test failed'); }
      setAgentState('detected'); setMessage(`Printer ready: ${profile?.printer_name || detected?.name}.`);
    } catch (reason) { setAgentState('connection-failed'); setMessage(reason instanceof Error ? reason.message : 'Connection test failed'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!skuCode) { setBatches([]); setBatch(''); return; }
    let active = true; setCatalogBusy(true); if (!generationBatchId) { setBatch(''); setQuantity('1'); }
    const params = new URLSearchParams({ sku_code: skuCode });
    if (generationBatchId) params.set('generation_batch_id', generationBatchId);
    if (plantId) params.set('plant_id', plantId);
    if (productionLineId) params.set('production_line_id', productionLineId);
    fetch(`/api/print/options?${params.toString()}`, { cache: 'no-store' }).then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load SKU batches'); if (active) setBatches(body.items || []); }).catch((error) => { if (active) setMessage(error instanceof Error ? error.message : 'Could not load SKU batches'); }).finally(() => { if (active) setCatalogBusy(false); });
    return () => { active = false; };
  }, [skuCode, generationBatchId, plantId, productionLineId]);
  useEffect(() => { if (available > 0) setQuantity((current) => String(Math.min(Math.max(Number(current) || 1, 1), available))); else setQuantity('1'); }, [batch, level, available]);

  async function exportBatch() {
    setBusy(true); setMessage('');
    try {
      if (!skuCode || !batch.trim() || !selectedBatch) throw new Error('Select an SKU and batch first.');
      const count = Number(quantity);
      if (!Number.isInteger(count) || count < 1 || count > available) throw new Error(`Choose a quantity from 1 to ${available} accepted labels.`);
      let body:any;
      if (!navigator.onLine && selectedRow && loadedLabelRowId===selectedRow.id && loadedLabels.length>=count) body={items:loadedLabels.slice(0,count),selection:{generation_batch_ids:[selectedRow.generation_batch_id],sku_code:selectedRow.sku_code,batch:selectedRow.batch,gtin:selectedRow.gtin}};
      else {
        const response = await fetch(`/api/print/labels?sku_code=${encodeURIComponent(skuCode)}&batch=${encodeURIComponent(batch.trim())}&level=${level}&quantity=${count}${generationBatchId ? `&generation_batch_id=${encodeURIComponent(generationBatchId)}` : ''}`, { cache: 'no-store' });
        body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Could not load print batch');
      }
      const items = body.items || [];
      const canonical = JSON.stringify(items.map((item: any) => ({ id: item.id, payload: item.payload, serial: item.serial, gtin: item.gtin, batch: item.batch })));
      const checksum = await hashText(canonical);
      const labels: LabelData[] = items.map((item: any) => ({ id: String(item.id), payload: String(item.payload || ''), codeType: level === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText: level === 'unit' ? formatUnitLabelDetails({ product: `${selectedSku?.sku_name || skuCode} (${skuCode})`, gtin: item.gtin || selectedBatch?.gtin || '', batch: item.batch || batch, mfd: item.mfd || selectedBatch?.mfd, expiry: item.expiry || selectedBatch?.expiry || '', mrp: item.mrp ?? selectedBatch?.mrp, serial: item.serial }) : `${selectedSku?.sku_name || skuCode} (${skuCode})\nGTIN ${item.gtin || selectedBatch?.gtin || ''}\nBatch ${item.batch || batch}  Expiry ${item.expiry || selectedBatch?.expiry || ''}\nSSCC · ${level} · ${item.packaging_quantity || 0} ${level === 'box' ? 'units' : level === 'carton' ? 'boxes' : 'cartons'} ${item.serial}`, metadata: { packagingLevel:level, product:selectedSku?.sku_name || skuCode, gtin:item.gtin || selectedBatch?.gtin || '', batch:item.batch || batch, mfd:item.mfd || selectedBatch?.mfd || '', expiry:item.expiry || selectedBatch?.expiry || '', mrp:item.mrp ?? selectedBatch?.mrp ?? '', packageQuantity:item.packaging_quantity || (level === 'unit' ? 1 : 0), serial:item.serial } }));
      if (format === 'CSV' || format === 'TXT') saveAs(new Blob([renderRawLabels(labels, format)], { type:format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      else await exportLabels(labels, format, `rxtrace-${level}-${batch}.${format.toLowerCase()}`);
      const manifestInput:ManifestInput = { format, count: items.length, batchId: body.selection?.generation_batch_ids?.length === 1 ? body.selection.generation_batch_ids[0] : null, generationBatchIds: body.selection?.generation_batch_ids || [], skuCode: body.selection?.sku_code || skuCode, batch: body.selection?.batch || batch, level, template, checksum, gtin:body.selection?.gtin || selectedBatch?.gtin || '', expiry:selectedBatch?.expiry || '', references:items.map((item:any)=>String(item.id)), identifiers:items.map((item:any)=>String(item.serial)), plantId:selectedRow?.plant_id || plantId || undefined, productionLineId:selectedRow?.production_line_id || productionLineId || undefined };
      if (!navigator.onLine && scope) {
        const queueKey=`rxtrace:print-queue:${scope}`; const pending=JSON.parse(localStorage.getItem(queueKey) || '[]'); pending.push({requestId:createIdempotencyKey(),input:manifestInput,status:'downloaded'}); localStorage.setItem(queueKey,JSON.stringify(pending));
        setMessage(`Downloaded ${items.length} labels. Manifest will synchronize later.`);
      } else {
        const manifest = await recordManifest(manifestInput);
        setMessage(`Downloaded ${items.length} ${level} label(s). Manifest ${manifest.id} is recorded as generated.`);
        await refresh();
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not export print batch'); }
    finally { setBusy(false); }
  }

  async function sendToPrinter() {
    setBusy(true); setMessage('');
    try {
      const row = selectedRow;
      const profile = profiles.find((item) => item.id === printerId);
      const detected = printers.find((item) => item.name === printerId);
      if (!row) throw new Error('Select a print batch first.');
      if (!plantId || !productionLineId) throw new Error('Select a plant and production line first.');
      if (!agentRunning || (!profile && !detected)) throw new Error('Printer unavailable. Please check your connection.');
      if (profile && ['cij','tij'].includes(String(profile.printer_type || '').toLowerCase())) throw new Error('Model protocol required. Download the print file until a model-specific adapter is installed.');
      if (profile?.supported_formats?.length && !profile.supported_formats.includes(format.toLowerCase())) throw new Error('Choose a format supported by this printer.');
      if (detected?.supported_formats?.length && !detected.supported_formats.map((value:string)=>value.toLowerCase()).includes(format.toLowerCase())) throw new Error('Choose a format supported by this printer.');
      const count = Number(quantity);
      if (!Number.isInteger(count) || count < 1 || count > row.available_quantity) throw new Error('Choose a quantity within the available labels.');
      if (loadedLabelRowId !== row.id || loadedLabels.length < count) throw new Error('Accepted labels are still loading for this batch.');
      const items = loadedLabels.slice(0, count);
      const labels: LabelData[] = items.map((item: any) => ({ id:String(item.id), payload:String(item.payload || ''), codeType:row.level === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText:row.level === 'unit' ? formatUnitLabelDetails({ product: row.sku_name + ' (' + row.sku_code + ')', gtin: item.gtin || row.gtin || '', batch: row.batch, mfd: item.mfd || row.mfd, expiry: item.expiry || row.expiry || '', mrp: item.mrp ?? row.mrp, serial: item.serial }) : [row.sku_name + ' (' + row.sku_code + ')', 'GTIN ' + (item.gtin || row.gtin || ''), 'Batch ' + row.batch + '  Expiry ' + (item.expiry || row.expiry || ''), 'Level ' + row.level + '  Quantity ' + (item.packaging_quantity || 1), 'SSCC ' + item.serial].join('\n'), metadata:{packagingLevel:row.level,product:row.sku_name,gtin:item.gtin || row.gtin || '',batch:row.batch,mfd:item.mfd || row.mfd || '',expiry:item.expiry || row.expiry || '',mrp:item.mrp ?? row.mrp ?? '',packageQuantity:item.packaging_quantity || (row.level === 'unit' ? 1 : 0),serial:item.serial} }));
      const content = ['ZPL','EPL','TXT','CSV'].includes(format) ? renderRawLabels(labels, format as 'ZPL'|'EPL'|'TXT'|'CSV') : await blobToBase64(await renderLabelsAsBlob(labels, format as 'PDF'|'PNG'|'JPG'));
      const requestId = createIdempotencyKey();
      const input: ManifestInput = {format,count,batchId:row.generation_batch_id,generationBatchIds:[row.generation_batch_id],skuCode:row.sku_code,batch:row.batch,level:row.level,template,checksum:await hashText(JSON.stringify(labels)),gtin:row.gtin || '',expiry:row.expiry || '',references:labels.map((item)=>item.id),identifiers:items.map((item:any)=>String(item.serial)),printerId:profile?.id,printerName:profile?.printer_name || detected?.name,printerModel:profile?.model || detected?.model,productionLine:lines.find((item)=>item.id===row.production_line_id)?.name || '',productionLineId:row.production_line_id || undefined,plantId:row.plant_id || undefined};
      const queueKey = 'rxtrace:print-queue:' + scope;
      const queue = JSON.parse(localStorage.getItem(queueKey) || '[]');
      queue.push({requestId,input,status:'pending'});
      localStorage.setItem(queueKey,JSON.stringify(queue));
      let agentResponse: Response;
      try {
        agentResponse = await fetch('http://127.0.0.1:17832/api/print',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({request_id:requestId,format:format.toLowerCase(),content:['PDF','PNG','JPG'].includes(format) ? undefined : content,content_base64:['PDF','PNG','JPG'].includes(format) ? content : undefined,printer:profile?.printer_name || detected?.name,local_identifier:profile?.local_identifier || detected?.local_identifier || detected?.identifier,connection_type:profile?.connection_type || detected?.type || 'windows',ip_address:profile?.ip_address || detected?.ip_address,port:profile?.port || detected?.port,baud_rate:profile?.baud_rate || detected?.baud_rate,confirmed:true})});
      } catch { setMessage('Printer unavailable. Please check your connection.'); return; }
      const agentBody = await agentResponse.json();
      if (agentBody.status === 'pending') { setMessage('Print queued; checking the local printer. Refresh Printers to update its status.'); return; }
      if (!agentResponse.ok) {
        const pending = JSON.parse(localStorage.getItem(queueKey) || '[]'); const job = pending.find((item:any)=>item.requestId===requestId);
        if (job) {job.status='failed';job.reason=agentBody.error || 'Print failed';localStorage.setItem(queueKey,JSON.stringify(pending));}
        await syncLocalQueue();
        throw new Error(agentBody.message || agentBody.error || 'Printer connection failed. Choose another printer or download.');
      }
      const pending = JSON.parse(localStorage.getItem(queueKey) || '[]'); const job = pending.find((item:any)=>item.requestId===requestId);
      if (job) {job.status='queued';localStorage.setItem(queueKey,JSON.stringify(pending));}
      await syncLocalQueue();
      setMessage('Print queued for ' + (profile?.printer_name || detected?.name) + '. Check print history for status.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not queue print job'); }
    finally { setBusy(false); }
  }
  async function addManualPrinter() {
    setBusy(true); setMessage('');
    try {
      const modelAdapterRequired = ['cij','tij'].includes(manualPrinter.printer_type);
      let connectionTested = false;
      if (!modelAdapterRequired) {
        const test = await fetch('http://127.0.0.1:17832/test-connection', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ connection_type:manualPrinter.connection_type, ip_address:manualPrinter.ip_address, port:Number(manualPrinter.port), printer_name:manualPrinter.printer_name, local_identifier:manualPrinter.local_identifier }) });
        const testBody = await test.json(); if (!test.ok || !testBody.connected) throw new Error(testBody.message || 'Printer connection test failed. Check the connection details.');
        connectionTested = true;
        if (!window.confirm(`Connection test passed. Save ${manualPrinter.printer_name} as an active printer profile?`)) { setMessage('Connection test passed; profile was not saved.'); return; }
      }
      const response = await fetch('/api/print/printers', { method:editingPrinterId?'PATCH':'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ...manualPrinter, id:editingPrinterId || undefined, edit:Boolean(editingPrinterId), plant_id:plantId, production_line_id:productionLineId, production_line:lines.find((item)=>item.id===productionLineId)?.name || '', port:manualPrinter.port ? Number(manualPrinter.port) : null, baud_rate:Number(manualPrinter.baud_rate), supported_formats:[manualPrinter.supported_format], local_identifier:manualPrinter.local_identifier, connection_tested:connectionTested, confirmed:true }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not save printer profile');
      if (modelAdapterRequired) {
        await fetch('http://127.0.0.1:17832/api/devices', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ device_id:body.item?.device_id || `printer-profile:${body.item?.id}`, category:'printer', manufacturer:manualPrinter.brand, model:manualPrinter.model, printer_type:manualPrinter.printer_type, adapter_type:manualPrinter.printer_type, protocol:manualPrinter.protocol, connection_type:manualPrinter.connection_type, supported_formats:[manualPrinter.supported_format.toLowerCase()] }) }).catch(()=>null);
      } else {
        await fetch('http://127.0.0.1:17832/api/printers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({printer_name:manualPrinter.printer_name,model:manualPrinter.model,connection_type:manualPrinter.connection_type,ip_address:manualPrinter.ip_address,port:Number(manualPrinter.port),baud_rate:Number(manualPrinter.baud_rate),local_identifier:manualPrinter.local_identifier,supported_formats:[manualPrinter.supported_format.toLowerCase()],connection_tested:true,confirmed:true})}).catch(()=>null);
      }
      setMessage(modelAdapterRequired ? `Saved ${manualPrinter.printer_name}. Model protocol required; download a print file until a model-specific adapter is installed.` : `Printer profile ${manualPrinter.printer_name} saved after a successful connection test.`); setEditingPrinterId(''); setManualPrinter({ brand:'',model:'',printer_name:'',printer_type:'label',protocol:'',connection_type:'ethernet',ip_address:'',port:'9100',baud_rate:'9600',supported_format:'ZPL',production_line:'',local_identifier:'' }); await loadPrinters();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not configure printer'); }
    finally { setBusy(false); }
  }

  async function disablePrinter(id:string) {
    try {
      const printer=profiles.find((item)=>item.id===id);
      const response = await fetch('/api/print/printers',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,is_active:false})});
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not disable printer');
      if (printer?.printer_name) await fetch(`http://127.0.0.1:17832/api/printers?name=${encodeURIComponent(printer.printer_name)}`,{method:'DELETE'}).catch(()=>null);
      setMessage('Printer disabled.'); await loadPrinters();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not disable printer'); }
  }
  function editPrinter(item:any) {
    setEditingPrinterId(item.id);
    setShowPrinterSetup(true);
    setManualPrinter({brand:item.brand || '',model:item.model || '',printer_name:item.printer_name || '',printer_type:item.printer_type || 'label',protocol:item.protocol || '',connection_type:item.connection_type || 'ethernet',ip_address:item.ip_address || '',port:String(item.port || 9100),baud_rate:String(item.baud_rate || 9600),supported_format:String(item.supported_formats?.[0] || 'zpl').toUpperCase(),production_line:item.production_line || '',local_identifier:item.local_identifier || ''});
  }

  async function recordDisposition() {
    setBusy(true); setMessage('');
    try {
      let label: any = null;
      if (disposition === 'reprint_requested') {
        const lookup = await fetch(`/api/print/labels?serial=${encodeURIComponent(serial)}&level=${reprintLevel}`, { cache: 'no-store' }); const found = await lookup.json();
        if (!lookup.ok) throw new Error(found.error || 'Label not found'); label = found.item;
        const original = createReprintLabel({ id: label.id, serial: label.serial, payload: label.payload });
        const product=skus.find((item)=>item.sku_code===label.sku_code)?.sku_name || label.sku_code || 'Product';
        const data: LabelData = { id: original.id, payload: original.payload, codeType: reprintLevel === 'unit' ? 'DATAMATRIX' : 'GS1_128', displayText: reprintLevel === 'unit' ? formatUnitLabelDetails({ product: `${product} (${label.sku_code || ''})`, gtin: label.gtin, batch: label.batch, mfd: label.mfd, expiry: label.expiry, mrp: label.mrp, serial: original.serial }) : `${product} (${label.sku_code || ''})\nGTIN ${label.gtin || ''}\nBatch ${label.batch || ''}  Expiry ${label.expiry || ''}\nLevel ${reprintLevel}  Quantity ${label.packaging_quantity || 1}\nSSCC ${original.serial}`, metadata:{packagingLevel:reprintLevel,product,gtin:label.gtin || '',batch:label.batch || '',mfd:label.mfd || '',expiry:label.expiry || '',mrp:label.mrp ?? '',packageQuantity:label.packaging_quantity || 1,serial:original.serial} };
        if (format === 'CSV' || format === 'TXT') {
          saveAs(new Blob([renderRawLabels([data],format)], { type: format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), `reprint_${serial}.${format.toLowerCase()}`);
        } else await exportLabels([data], format, `reprint_${serial}.${format.toLowerCase()}`);
        await recordManifest({ format, count: 1, batchId: label.generation_batch_id || null, generationBatchIds:label.generation_batch_id?[label.generation_batch_id]:[], template, checksum: await hashText(JSON.stringify(data)), status: 'reprinted', reason, skuCode:label.generation_batch_id?label.sku_code:undefined, batch:label.generation_batch_id?label.batch:undefined, level:label.generation_batch_id?reprintLevel:undefined, gtin:label.gtin || '', references:label.generation_batch_id?[label.id]:undefined, identifiers:[original.serial], plantId, productionLineId, productionLine:lines.find((item)=>item.id===productionLineId)?.name || '' });
      }
      if (reprintLevel === 'unit') { const res = await fetch('/api/print/dispositions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serial, reason, disposition, plant_id: plantId, production_line_id: productionLineId }) }); const out = await res.json(); if (!res.ok) throw new Error(out.error?.message || out.error || 'Could not save disposition'); }
      else if (disposition !== 'reprint_requested') throw new Error('Record SSCC damaged or rejected status from its print manifest in Print History.');
      setMessage(disposition === 'reprint_requested' ? 'Reprint file exported and audited.' : 'Label disposition recorded.'); setSerial(''); setReason(''); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save disposition'); }
    finally { setBusy(false); }
  }
  function downloadManifest(row:any) {
    saveAs(new Blob([JSON.stringify(row,null,2)],{type:'application/json'}),`rxtrace-print-manifest-${row.id}.json`);
  }
  async function reprintManifest(row:any) {
    const reason = window.prompt('Reason for reprinting these original labels:')?.trim();
    if (!reason) return;
    setBusy(true); setMessage('');
    try {
      const level = row.packaging_level as PrintLevel;
      const refs:string[] = Array.isArray(row.label_references) ? row.label_references : [];
      if (!refs.length || !row.sku_code_snapshot || !row.product_batch_snapshot || !level) throw new Error('This manifest does not include label references. Use the serial reprint form.');
      const params = new URLSearchParams({sku_code:row.sku_code_snapshot,batch:row.product_batch_snapshot,level,quantity:String(refs.length)});
      if (row.generation_batch_id) params.set('generation_batch_id',row.generation_batch_id);
      const response = await fetch(`/api/print/labels?${params}`,{cache:'no-store'});
      const body = await response.json(); if (!response.ok && !Array.isArray(row.identifier_references)) throw new Error(body.error || 'Could not reload labels for reprint');
      const byId = new Map((body.items || []).map((item:any)=>[String(item.id),item]));
      const items:any[] = refs.map((id)=>byId.get(String(id)));
      const identifiers:string[] = Array.isArray(row.identifier_references) ? row.identifier_references : [];
      for (let index=0;index<items.length;index++) if (!items[index] && identifiers[index]) {
        const lookup=await fetch(`/api/print/labels?serial=${encodeURIComponent(identifiers[index])}&level=${level}`,{cache:'no-store'});
        const found=await lookup.json(); if (lookup.ok && String(found.item?.id)===String(refs[index])) items[index]=found.item;
      }
      if (items.some((item)=>!item)) throw new Error('Some original labels could not be verified. Use the serial reprint form.');
      const labels:LabelData[] = items.map((item:any)=>({id:String(item.id),payload:String(item.payload),codeType:level==='unit'?'DATAMATRIX':'GS1_128',displayText:level==='unit'?formatUnitLabelDetails({product:row.sku_name_snapshot || row.sku_code_snapshot,gtin:item.gtin || row.gtin_snapshot || '',batch:row.product_batch_snapshot,mfd:item.mfd || row.mfd_snapshot,expiry:item.expiry || row.expiry_snapshot || '',mrp:item.mrp ?? row.mrp_snapshot,serial:item.serial}):[row.sku_name_snapshot || row.sku_code_snapshot,'GTIN '+(item.gtin || row.gtin_snapshot || ''),'Batch '+row.product_batch_snapshot+'  Expiry '+(item.expiry || row.expiry_snapshot || ''),'Level '+level+'  Quantity '+(item.packaging_quantity || 1),'SSCC '+item.serial].join('\n'),metadata:{packagingLevel:level,product:row.sku_name_snapshot || row.sku_code_snapshot,gtin:item.gtin || row.gtin_snapshot || '',batch:row.product_batch_snapshot,mfd:item.mfd || row.mfd_snapshot || '',expiry:item.expiry || row.expiry_snapshot || '',mrp:item.mrp ?? row.mrp_snapshot ?? '',packageQuantity:item.packaging_quantity || (level==='unit'?1:0),serial:item.serial}}));
      const outputFormat = row.format.toUpperCase() as PrintFormat;
      if (outputFormat==='CSV' || outputFormat==='TXT') saveAs(new Blob([renderRawLabels(labels,outputFormat)],{type:'text/plain'}),`rxtrace-reprint-${row.id}.${row.format}`);
      else await exportLabels(labels,outputFormat,`rxtrace-reprint-${row.id}.${row.format}`);
      const reprint = await recordManifest({format:outputFormat,count:labels.length,batchId:row.generation_batch_id,generationBatchIds:row.generation_batch_ids || (row.generation_batch_id?[row.generation_batch_id]:[]),skuCode:row.sku_code_snapshot,batch:row.product_batch_snapshot,level,template:row.template_key || 'standard-unit',checksum:await hashText(JSON.stringify(labels)),status:'reprinted',reason,gtin:row.gtin_snapshot || '',expiry:row.expiry_snapshot || '',references:refs,identifiers:items.map((item:any)=>String(item.serial)),plantId:row.plant_id || undefined,productionLineId:row.production_line_id || undefined,productionLine:row.production_line || undefined});
      setMessage(`Reprint downloaded with the original identifiers. Manifest ${reprint.id} recorded.`); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not reprint labels'); }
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
  return <div className="mx-auto max-w-6xl space-y-6"><div><h1 className="text-3xl font-semibold">Print Center</h1><p className="mt-1 text-sm text-gray-600">Select generated or imported labels, download them, or send them to a printer.</p></div>{message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}<Alert className="border-blue-200 bg-blue-50"><AlertDescription>Download complete labels in PDF, PNG, JPG, ZPL, EPL, CSV or TXT. Imported serial identifiers are reused as received.</AlertDescription></Alert><ShipmentDocumentsPanel />
    <Card><CardHeader><CardTitle>Print batches</CardTitle><CardDescription>Imported batches retain the original accepted serials. Printing does not create serials or consume label quota.</CardDescription></CardHeader><CardContent className="space-y-3"><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">Received / generated</th><th className="p-2">Origin</th><th className="p-2">SKU</th><th className="p-2">Batch</th><th className="p-2">GTIN</th><th className="p-2">Expiry</th><th className="p-2">Level</th><th className="p-2">Available</th><th className="p-2">Print status</th><th className="p-2">Manifest</th><th className="p-2"></th></tr></thead><tbody>{batchRows.map((row)=><tr key={row.id} className="border-b"><td className="p-2">{new Date(row.generated_at).toLocaleString()}</td><td className="p-2">{row.batch_kind === 'imported' ? 'Imported · ERP' : 'Generated'}</td><td className="p-2">{row.sku_name} ({row.sku_code})</td><td className="p-2">{row.batch}</td><td className="p-2">{row.gtin || "—"}</td><td className="p-2">{row.expiry || "—"}</td><td className="p-2 capitalize">{row.level}</td><td className="p-2">{row.available_quantity}</td><td className="p-2">{row.print_status || 'Not printed'}</td><td className="p-2">{row.manifest_status || "—"}</td><td className="p-2"><Button size="sm" variant={selectedRowId===row.id?'default':'outline'} onClick={()=>selectBatchRow(row)}>{row.batch_kind === 'imported' ? 'Select imported' : 'Select'}</Button></td></tr>)}</tbody></table></div>{!batchRows.length && <p className="text-sm text-muted-foreground">No printable labels are available yet.</p>}{hasMoreRows && <Button variant="outline" disabled={loadingRows} onClick={()=>void loadBatchRows(nextBatchOffset)}>Load more batches</Button>}</CardContent></Card>
    <Card><CardHeader><CardTitle>Selected labels</CardTitle><CardDescription>Choose a plant, production line, format and printer for the selected batch.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-3">
       <div className="md:col-span-3 text-sm">{selectedRow ? <><strong>{selectedRow.sku_name} ({selectedRow.sku_code})</strong><div>GTIN {selectedRow.gtin || '—'} · Batch {selectedRow.batch} · Expiry {selectedRow.expiry || '—'} · {selectedRow.level.toUpperCase()} · {selectedRow.available_quantity} accepted labels</div><div>Loaded labels: {loadedLabelRowId===selectedRow.id ? loadedLabels.length : 0}</div><div className="font-mono text-xs">{loadedLabelRowId===selectedRow.id ? loadedLabels.slice(0,10).map((item:any)=>item.serial).join(", ") : ""}</div></> : 'Select a generated or imported batch above.'}</div>
      <div><Label>Quantity</Label><Input type="number" min={1} max={available} value={quantity} onChange={(event)=>setQuantity(event.target.value)} disabled={!selectedRow}/></div>
      <div><Label>Template</Label><Select value={template} onValueChange={setTemplate}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="standard-unit">Standard unit</SelectItem><SelectItem value="compact-sscc">Compact SSCC</SelectItem><SelectItem value="warehouse">Warehouse</SelectItem></SelectContent></Select></div>
      <div><Label>Format</Label><Select value={format} onValueChange={(value:string)=>setFormat(value as PrintFormat)}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{(['PDF','PNG','JPG','ZPL','EPL','TXT','CSV'] as PrintFormat[]).map((item)=><SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div>
      <div className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">Using shared context: {plants.find((item)=>item.id===plantId)?.name || 'Select a plant'} / {lines.find((item)=>item.id===productionLineId)?.name || 'Select a production line'}</div>
      <div><Label>Printer</Label><Select value={printerId || 'none'} onValueChange={(value)=>setPrinterId(value==='none'?'':value)} disabled={!productionLineId || !agentRunning}><SelectTrigger><SelectValue placeholder="Select printer"/></SelectTrigger><SelectContent><SelectItem value="none">Select printer</SelectItem>{profiles.filter((item)=>item.plant_id===plantId && item.production_line_id===productionLineId).map((item)=><SelectItem key={item.id} value={item.id}>{item.printer_name} · {item.model || item.connection_type}</SelectItem>)}</SelectContent></Select></div>
      <div className="md:col-span-3 flex items-center gap-3 text-sm"><span>{agentState==='detected' ? 'Printer ready' : agentState==='no-printers' ? 'No printer found' : agentState==='checking' ? 'Looking for printers' : agentState==='online' ? 'Looking for printers' : 'Printer connection failed. Check the agent, then retry or download.'}</span><Button variant="outline" size="sm" onClick={()=>void loadPrinters()}>Refresh Printers</Button></div>
      {printers.length>0 && <div className="md:col-span-3 text-xs">{printers.map((item)=><div key={item.name}>{item.name} · {item.model || 'Unknown model'} · {item.type || 'Printer'} · {item.status || 'Unknown status'} · {item.connection_identifier || item.identifier || '—'} · {(item.supported_formats || []).join(', ').toUpperCase()}</div>)}</div>}
      <div className="md:col-span-3 flex gap-2"><Button disabled={busy || !selectedRow || Number(quantity)<1 || Number(quantity)>available} onClick={()=>void exportBatch()}>{selectedRow?.batch_kind === 'imported' ? 'Download Imported Labels' : 'Download Label'}</Button><Button disabled={busy || !selectedRow || !plantId || !productionLineId || Number(quantity)<1 || Number(quantity)>available} onClick={()=>void sendToPrinter()}>{selectedRow?.batch_kind === 'imported' ? 'Print Imported Labels' : 'Print'}</Button></div>
    </CardContent></Card>
    <Button variant="outline" onClick={()=>setShowPrinterSetup((value)=>!value)}>{showPrinterSetup ? "Close printer setup" : "Add Printer Manually"}</Button>{showPrinterSetup && <Card><CardHeader><CardTitle>Printer setup</CardTitle><CardDescription>Add a printer to the selected plant and production line after a connection test.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-4"><Input aria-label="Brand" placeholder="Brand" value={manualPrinter.brand} onChange={(e)=>setManualPrinter({...manualPrinter,brand:e.target.value})}/><Input aria-label="Model" placeholder="Model" value={manualPrinter.model} onChange={(e)=>setManualPrinter({...manualPrinter,model:e.target.value})}/><Input aria-label="Printer name" placeholder="Printer name" value={manualPrinter.printer_name} onChange={(e)=>setManualPrinter({...manualPrinter,printer_name:e.target.value})}/><Select value={manualPrinter.connection_type} onValueChange={(value)=>setManualPrinter({...manualPrinter,connection_type:value})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="ethernet">Ethernet</SelectItem><SelectItem value="usb">USB</SelectItem><SelectItem value="rs232">RS-232</SelectItem></SelectContent></Select><Input aria-label="IP address" placeholder="IP address" value={manualPrinter.ip_address} onChange={(e)=>setManualPrinter({...manualPrinter,ip_address:e.target.value})}/><Input aria-label="Port" placeholder="Port" value={manualPrinter.port} onChange={(e)=>setManualPrinter({...manualPrinter,port:e.target.value})}/><Input aria-label="Baud rate" placeholder="Baud rate" value={manualPrinter.baud_rate} onChange={(e)=>setManualPrinter({...manualPrinter,baud_rate:e.target.value})}/><Input aria-label="Device identifier" placeholder="Windows queue or COM port" value={manualPrinter.local_identifier} onChange={(e)=>setManualPrinter({...manualPrinter,local_identifier:e.target.value})}/><Select value={manualPrinter.supported_format} onValueChange={(value)=>setManualPrinter({...manualPrinter,supported_format:value})}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{(['ZPL','EPL','PDF','PNG','JPG','TXT','CSV']).map((item)=><SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select><Button disabled={busy || !manualPrinter.printer_name || !plantId || !productionLineId || !agentRunning} onClick={()=>void addManualPrinter()}>Test Connection and Save</Button>{profiles.filter((item)=>item.plant_id===plantId && item.production_line_id===productionLineId).map((item)=><div key={item.id} className="flex items-center gap-2 text-sm">{item.printer_name}<Button variant="outline" size="sm" onClick={()=>void testSelectedPrinter(item.id)}>Test Connection</Button><Button variant="outline" size="sm" onClick={()=>void disablePrinter(item.id)}>Disable</Button><Button variant="outline" size="sm" onClick={()=>editPrinter(item)}>Edit</Button></div>)}</CardContent></Card>}    <Card><CardHeader><CardTitle>Reprint, reject or damage</CardTitle><CardDescription>Every disposition requires a reason. Reprints reuse the original serial and record a manifest.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-4"><div><Label>Existing serial or SSCC</Label><Input value={serial} onChange={(event) => setSerial(event.target.value)} /></div><div><Label>Packaging level</Label><Select value={reprintLevel} onValueChange={(value:string)=>setReprintLevel(value as PrintLevel)}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent>{(['unit','box','carton','pallet'] as PrintLevel[]).map((item)=><SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div><div><Label>Disposition</Label><Select value={disposition} onValueChange={setDisposition}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="reprint_requested">Reprint</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="damaged">Damaged</SelectItem><SelectItem value="voided">Voided</SelectItem></SelectContent></Select></div><div><Label>Reason</Label><Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></div><div className="flex items-end"><Button disabled={busy || !serial.trim() || !reason.trim()} onClick={() => void recordDisposition()}>{disposition === 'reprint_requested' ? 'Export reprint' : 'Record disposition'}</Button></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Print history</CardTitle><CardDescription>Latest 10 jobs. Full audit history is retained in the database.</CardDescription></CardHeader><CardContent className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Date</th><th className="p-2">SKU / batch</th><th className="p-2">Level / quantity</th><th className="p-2">Plant / line / printer</th><th className="p-2">Format</th><th className="p-2">Status</th><th className="p-2">Actions</th></tr></thead><tbody>{manifests.slice(0,10).map((row)=><tr key={row.id} className="border-b align-top"><td className="p-2">{new Date(row.created_at).toLocaleString()}</td><td className="p-2">{row.sku_name_snapshot || row.sku_code_snapshot || '—'}<div>{row.product_batch_snapshot || '—'}</div></td><td className="p-2 capitalize">{row.packaging_level || '—'} · {row.item_count}</td><td className="p-2">{plants.find((item)=>item.id===row.plant_id)?.name || '—'} / {row.production_line || '—'} / {row.printer_name || 'Download'}</td><td className="p-2 uppercase">{row.format}</td><td className="p-2">{row.status}</td><td className="p-2"><div className="flex flex-wrap gap-1"><Button size="sm" variant="outline" onClick={()=>setDetailManifestId(detailManifestId===row.id?'':row.id)}>Details</Button><Button size="sm" variant="outline" disabled={busy} onClick={()=>void reprintManifest(row)}>Reprint</Button><Button size="sm" variant="outline" onClick={()=>downloadManifest(row)}>Download manifest</Button>{['generated','queued','sent_to_printer','reprinted'].includes(row.status) && <Button size="sm" variant="outline" disabled={busy} onClick={()=>void markManifest(row,'printed')}>Mark printed</Button>}{['generated','queued','sent_to_printer','printed','reprinted'].includes(row.status) && <><Button size="sm" variant="outline" disabled={busy} onClick={()=>void markManifest(row,'damaged')}>Damaged</Button><Button size="sm" variant="outline" disabled={busy} onClick={()=>void markManifest(row,'rejected')}>Rejected</Button></>}</div>{detailManifestId===row.id && <div className="mt-2 space-y-1 text-xs"><div>Request: {row.request_id}</div><div>GTIN: {row.gtin_snapshot || '—'} · Expiry: {row.expiry_snapshot || '—'}</div><div>Template: {row.template_key} · Checksum: {row.checksum_sha256}</div><div>Identifiers: {JSON.stringify(row.identifier_references || row.label_references || [])}</div>{(row.events || []).map((event:any)=><div key={event.id}>{event.status} · {event.reason || 'confirmed'} · {new Date(event.event_time).toLocaleString()}</div>)}</div>}</td></tr>)}</tbody></table>{!manifests.length && <p className="py-4 text-sm text-muted-foreground">No print history yet.</p>}</CardContent></Card></div>;
}
