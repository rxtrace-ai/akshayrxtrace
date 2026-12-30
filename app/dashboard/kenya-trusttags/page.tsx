"use client";

import JSZip from 'jszip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileArchive, RefreshCw, Upload } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';

type ApiResult = Record<string, any>;
type ExportRow = { id: string; file_type: string; file_name: string; adapter_version: string; checksum_sha256: string; row_count: number; status: string; request_id: string; sku_id: string | null; batch: string | null; shipment_id: string | null; created_by: string; created_at: string; download_count: number; last_downloaded_at?: string | null; metadata: Record<string, any> };
type ImportRow = { id: string; source_export_id: string; request_id: string; source_file_name: string; status: string; row_count: number; accepted_count: number; rejected_count: number; duplicate_count: number; unknown_count: number; created_by: string; created_at: string; committed_at?: string | null };
type Preview = { session: any; rows: any[]; counts: Record<string, number>; headerErrors: string[]; parseErrors: Array<{ row: number; message: string }>; sourceFileName: string };
type PendingImport = { sourceExportId: string; file: File; requestId: string };

const FILE_TYPES = [
  { id: 'trusttags_csv', label: 'TrustTags CSV', extension: '.csv' },
  { id: 'epcis_2_jsonld', label: 'EPCIS 2.0 JSON-LD', extension: '.jsonld' },
  { id: 'epcis_1_2_xml', label: 'EPCIS 1.2 XML', extension: '.xml' },
  { id: 'reconciliation_csv', label: 'Reconciliation CSV', extension: '.csv' },
];
const EMPTY_LIST: any[] = [];

function readableError(value: unknown, fallback = 'The request could not be completed.') {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const error = value as Record<string, unknown>;
    if (typeof error.error === 'string') return error.error;
    if (typeof error.message === 'string') return error.message;
  }
  return fallback;
}

async function responseJson(response: Response): Promise<ApiResult> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(readableError(body, `Request failed (${response.status}).`));
  return body;
}

function saveText(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileLabel(type: string) { return FILE_TYPES.find((item) => item.id === type)?.label || type; }

export default function KenyaTrustTagsExchangePage() {
  const { data: operationalContext, plantId, lineId } = useOperationalContext();
  const [data, setData] = useState<ApiResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [skuId, setSkuId] = useState('');
  const [batch, setBatch] = useState('');
  const [shipmentId, setShipmentId] = useState('');
  const [validation, setValidation] = useState<ApiResult | null>(null);
  const [generated, setGenerated] = useState<ExportRow[]>([]);
  const [uncertainIds, setUncertainIds] = useState<Record<string, string>>({});
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [exportFilter, setExportFilter] = useState({ query: '', status: 'all', type: 'all', sku: 'all', batch: '', shipment: 'all', createdBy: '', from: '', to: '' });
  const [importFilter, setImportFilter] = useState({ query: '', status: 'all' });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [viewedImport, setViewedImport] = useState<{ id: string; rows: any[]; page: number; totalRows: number } | null>(null);
  const [detailId, setDetailId] = useState('');
  const [uncertainImport, setUncertainImport] = useState<PendingImport | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const selectedSource = useRef<string>('');
  const zipRunning = useRef(false);

  const refresh = useCallback(async (requestedShipment?: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (requestedShipment) params.set('shipment_id', requestedShipment);
      if (plantId) params.set('plant_id', plantId);
      if (lineId) params.set('production_line_id', lineId);
      const query = params.size ? `?${params.toString()}` : '';
      const next = await responseJson(await fetch(`/api/kenya-trusttags/exchange${query}`, { cache: 'no-store' }));
      setData(next);
      setMapping({ ...(next.provider?.columns || {}), ...(next.fileProfile?.mapping || {}) });
      setError('');
    } catch (caught) { setError(readableError(caught, 'Could not load Kenya / TrustTags Exchange.')); }
    finally { setLoading(false); }
  }, [plantId, lineId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const skus = data?.skus || EMPTY_LIST;
  const batches = data?.batches || EMPTY_LIST;
  const shipments = data?.shipments || EMPTY_LIST;
  const selectedSku = skus.find((item: any) => item.id === skuId);
  const selectedBatch = batches.find((item: any) => item.skuId === skuId && item.batch === batch);
  const skuBatches = useMemo(() => batches.filter((item: any) => item.skuId === skuId), [batches, skuId]);
  const invalidRecordCount = validation ? (validation.errors || []).some((item: any) => item.row === 0)
    ? Number(validation.counts?.units || 0)
    : Math.min(Number(validation.counts?.units || 0), new Set((validation.errors || []).map((item: any) => item.row)).size) : 0;
  const validRecordCount = validation ? Math.max(0, Number(validation.counts?.units || 0) - invalidRecordCount) : 0;
  const exports: ExportRow[] = data?.exports || EMPTY_LIST as ExportRow[];
  const imports: ImportRow[] = data?.imports || EMPTY_LIST as ImportRow[];
  const filteredExports = useMemo(() => exports.filter((item) => {
    const skuName = skus.find((sku: any) => sku.id === item.sku_id)?.name || '';
    const text = `${item.file_name} ${item.request_id} ${item.status} ${skuName} ${item.batch || ''}`.toLowerCase();
    const created = new Date(item.created_at).toISOString().slice(0, 10);
    return (!exportFilter.query || text.includes(exportFilter.query.toLowerCase())) && (exportFilter.status === 'all' || item.status === exportFilter.status) &&
      (exportFilter.type === 'all' || item.file_type === exportFilter.type) && (exportFilter.sku === 'all' || item.sku_id === exportFilter.sku) &&
      (!exportFilter.batch || String(item.batch || '').toLowerCase().includes(exportFilter.batch.toLowerCase())) && (!exportFilter.createdBy || item.created_by.toLowerCase().includes(exportFilter.createdBy.toLowerCase())) &&
      (exportFilter.shipment === 'all' || item.shipment_id === exportFilter.shipment) && (!exportFilter.from || created >= exportFilter.from) && (!exportFilter.to || created <= exportFilter.to);
  }), [exports, exportFilter, skus]);
  const filteredImports = useMemo(() => imports.filter((item) => `${item.source_file_name} ${item.request_id} ${item.status}`.toLowerCase().includes(importFilter.query.toLowerCase()) && (importFilter.status === 'all' || item.status === importFilter.status)), [imports, importFilter]);

  async function runValidation() {
    setBusy('validate'); setMessage(''); setError(''); setValidation(null);
    try {
      const response = await fetch('/api/kenya-trusttags/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'validate', sku_id: skuId, batch, shipment_id: shipmentId || null }) });
      const body = await response.json().catch(() => ({}));
      if (body.validation) setValidation(body.validation);
      if (!response.ok || body.success === false) {
        setError(readableError(body, 'Validation failed.'));
        if (body.errorCsv) saveText('kenya-validation-errors.csv', body.errorCsv);
        return;
      }
      setMessage(`${body.availableUnits} units passed Kenya and hierarchy validation.`);
    } catch (caught) {
      setError(readableError(caught, 'Validation failed.'));
    } finally { if (zipRunning.current) setBusy('zip'); else setBusy(''); }
  }

  async function generate(type: string, retryId?: string) {
    const requestId = retryId || uncertainIds[type] || crypto.randomUUID();
    setBusy(type); setMessage(''); setError('');
    try {
      const result = await responseJson(await fetch('/api/kenya-trusttags/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'generate', sku_id: skuId, batch, shipment_id: shipmentId || null, file_type: type, request_id: requestId }) }));
      setUncertainIds((old) => { const next = { ...old }; delete next[type]; return next; });
      setGenerated((old) => [result.manifest, ...old.filter((item) => item.id !== result.manifest.id)]);
      setMessage(`${result.fileName} is ready. Request ${result.manifest.request_id}. SHA-256 ${result.checksum}.`);
      await refresh(shipmentId || undefined);
      return result;
    } catch (caught) {
      // A rejected HTTP response is a known failure; only a network exception keeps its request ID for safe replay.
      if (caught instanceof TypeError) setUncertainIds((old) => ({ ...old, [type]: requestId }));
      else setUncertainIds((old) => { const next = { ...old }; delete next[type]; return next; });
      setError(readableError(caught, 'Export generation failed.'));
      throw caught;
    } finally { setBusy(''); }
  }

  async function downloadAllZip() {
    setBusy('zip'); setError(''); setMessage('');
    zipRunning.current = true;
    try {
      const zip = new JSZip();
      const checksums: string[] = ['file_name,file_type,row_or_event_count,sha256,request_id'];
      for (const type of FILE_TYPES) {
        const generatedFile = await generate(type.id);
        if (!generatedFile?.downloadUrl) throw new Error(`Could not create ${type.label}.`);
        const response = await fetch(generatedFile.downloadUrl, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Could not download ${type.label}.`);
        zip.file(generatedFile.fileName, await response.blob());
        checksums.push([generatedFile.fileName, generatedFile.fileType, generatedFile.rowCount, generatedFile.checksum, generatedFile.manifest?.request_id].map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(','));
      }
      zip.file('checksums.csv', checksums.join('\r\n'));
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `kenya-trusttags-${batch || 'exchange'}.zip`; link.click(); URL.revokeObjectURL(url);
      setMessage('All four files were generated, checksummed, recorded, and added to the ZIP.');
    } catch (caught) { setError(readableError(caught, 'Could not prepare the ZIP.')); }
    finally { zipRunning.current = false; setBusy(''); }
  }

  async function saveMapping() {
    setBusy('mapping'); setError(''); setMessage('');
    try {
      await responseJson(await fetch('/api/kenya-trusttags/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_mapping', mapping }) }));
      setMessage('TrustTags CSV column mapping saved.'); await refresh(shipmentId || undefined);
    } catch (caught) { setError(readableError(caught, 'Could not save CSV mapping.')); }
    finally { setBusy(''); }
  }

  async function uploadResponse(sourceExportId: string, file?: File, replay?: PendingImport) {
    const selectedFile = replay?.file || file;
    if (!selectedFile) return;
    const requestId = replay?.requestId || crypto.randomUUID();
    setBusy('import'); setError(''); setMessage(''); selectedSource.current = sourceExportId;
    try {
      const form = new FormData(); form.set('file', selectedFile); form.set('source_export_id', sourceExportId); form.set('request_id', requestId);
      const result = await responseJson(await fetch('/api/kenya-trusttags/imports/preview', { method: 'POST', body: form }));
      setUncertainImport(null);
      setPreview({ session: result.session, rows: result.rows || [], counts: result.counts || {}, headerErrors: result.headerErrors || [], parseErrors: result.parseErrors || [], sourceFileName: result.sourceFileName || selectedFile.name });
      setMessage(`Response preview saved: ${result.counts?.accepted || 0} accepted, ${result.counts?.rejected || 0} rejected, ${result.counts?.duplicate || 0} duplicate, ${result.counts?.unknown || 0} unknown.`);
      await refresh(shipmentId || undefined);
    } catch (caught) {
      if (caught instanceof TypeError) setUncertainImport({ sourceExportId, file: selectedFile, requestId });
      else setUncertainImport(null);
      setError(readableError(caught, 'Could not preview response CSV.'));
    }
    finally { setBusy(''); if (uploadInput.current) uploadInput.current.value = ''; }
  }

  async function commitImport(sessionId: string) {
    if (!window.confirm('Save these accepted, rejected, duplicate, and unknown results to the reconciliation history?')) return;
    setBusy(`commit-${sessionId}`); setError('');
    try {
      await responseJson(await fetch(`/api/kenya-trusttags/imports/${sessionId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) }));
      setMessage('Reconciliation results committed and linked to the source export.'); setPreview(null); await refresh(shipmentId || undefined);
    } catch (caught) { setError(readableError(caught, 'Could not commit reconciliation results.')); }
    finally { setBusy(''); }
  }

  async function viewImport(sessionId: string, page = 1) {
    setBusy(`view-${sessionId}`);
    try {
      const result = await responseJson(await fetch(`/api/kenya-trusttags/imports/${sessionId}?page=${page}&page_size=100`, { cache: 'no-store' }));
      setViewedImport({ id: sessionId, rows: result.rows || [], page: result.page, totalRows: result.totalRows || 0 });
    } catch (caught) { setError(readableError(caught, 'Could not load import details.')); }
    finally { setBusy(''); }
  }

  async function updateExportStatus(exportId: string, status: 'uploaded_externally' | 'response_pending') {
    setBusy(`status-${exportId}`); setError('');
    try {
      await responseJson(await fetch(`/api/kenya-trusttags/exports/${exportId}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) }));
      setMessage(`Export status updated to ${status.replaceAll('_', ' ')}.`); await refresh(shipmentId || undefined);
    } catch (caught) { setError(readableError(caught, 'Could not update export status.')); }
    finally { setBusy(''); }
  }

  async function downloadZipFromHistory(item: ExportRow) {
    const response = await fetch(`/api/kenya-trusttags/exports/${item.id}/download`, { cache: 'no-store' });
    if (!response.ok) { setError('Could not download export file.'); return; }
    const blob = await response.blob(); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = item.file_name; link.click(); URL.revokeObjectURL(url);
  }

  const selectedShipment = shipments.find((item: any) => item.id === shipmentId);
  const fieldNames = Object.keys(data?.provider?.columns || {});

  return <div className="mx-auto max-w-7xl space-y-6 p-1">
    <header className="space-y-1"><h1 className="text-3xl font-semibold">Kenya / TrustTags Exchange</h1><p className="text-sm text-gray-600">Validate serialized product hierarchy, generate exchange files, manually upload them to TrustTags, then reconcile its response file.</p></header>
    <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">Using {operationalContext?.company?.name || 'your company'} · {operationalContext?.plants?.find((plant) => plant.id === plantId)?.name || 'all permitted plants'} · {operationalContext?.lines?.find((line) => line.id === lineId)?.name || 'all permitted lines'}.</p>
    {error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertDescription>{error}</AlertDescription></Alert>}
    {message && <Alert className="border-emerald-300 bg-emerald-50"><CheckCircle2 className="h-4 w-4 text-emerald-700" /><AlertDescription>{message}</AlertDescription></Alert>}
    {loading && <Alert><AlertDescription>Loading company adapter profile and exchange history…</AlertDescription></Alert>}
    {data?.configuration?.message && <Alert className="border-blue-200 bg-blue-50"><CheckCircle2 className="h-4 w-4 text-blue-700" /><AlertDescription>{data.configuration.message}</AlertDescription></Alert>}

    <Card><CardHeader><CardTitle>1. Select data</CardTitle><CardDescription>Kenya rules are validated on the server. Shipment scope is required for Plant Managers and Line Supervisors.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <div><Label>Country</Label><Input value="Kenya (KE)" readOnly /></div>
      <div><Label>Provider</Label><Input value="TrustTags file exchange" readOnly /></div>
      <div><Label>Shipment{data?.permissions?.requiresShipment ? ' (required for your role)' : ' (optional)'}</Label><Select disabled={busy !== ''} value={shipmentId || 'none'} onValueChange={(value) => { const next = value === 'none' ? '' : value; setShipmentId(next); setSkuId(''); setBatch(''); setValidation(null); setUncertainIds({}); if (data?.permissions?.requiresShipment) void refresh(next || undefined); }}><SelectTrigger><SelectValue placeholder="Select shipment" /></SelectTrigger><SelectContent>{!data?.permissions?.requiresShipment && <SelectItem value="none">No shipment</SelectItem>}{shipments.map((item: any) => <SelectItem value={item.id} key={item.id}>{item.shipment_number} · {item.status}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>SKU</Label><Select disabled={busy !== ''} value={skuId || 'none'} onValueChange={(value) => { setSkuId(value === 'none' ? '' : value); setBatch(''); setValidation(null); setUncertainIds({}); }}><SelectTrigger><SelectValue placeholder="Select SKU" /></SelectTrigger><SelectContent><SelectItem value="none">Select SKU</SelectItem>{skus.map((sku: any) => <SelectItem value={sku.id} key={sku.id}>{sku.code} · {sku.name}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>Batch</Label><Select disabled={busy !== '' || !skuId} value={batch || 'none'} onValueChange={(value) => { setBatch(value === 'none' ? '' : value); setValidation(null); setUncertainIds({}); }}><SelectTrigger><SelectValue placeholder="Select batch" /></SelectTrigger><SelectContent><SelectItem value="none">Select batch</SelectItem>{skuBatches.map((item: any, index: number) => <SelectItem key={`${item.skuId}-${item.batch}-${index}`} value={item.batch}>{item.batch} · {item.availableUnits} units · exp {item.expiry || 'missing'}</SelectItem>)}</SelectContent></Select></div>
      <div><Label>GTIN</Label><Input readOnly value={selectedBatch?.gtin || selectedSku?.gtin || ''} placeholder="Selected SKU GTIN" /></div>
      <div><Label>Expiry</Label><Input readOnly value={selectedBatch?.expiry || ''} placeholder="Selected batch expiry" /></div>
      <div><Label>Product registration ID</Label><Input readOnly value={validation?.productRegistration || data?.kenyaProfile?.config?.identifiers?.productRegistration || ''} placeholder="Configured in Kenya profile" /></div>
      <div><Label>Available serialized units</Label><Input readOnly value={selectedBatch?.availableUnits ?? validation?.availableUnits ?? ''} /></div>
      <div className="flex items-end gap-2 xl:col-span-4"><Button disabled={busy !== '' || !skuId || !batch || (data?.permissions?.requiresShipment && !shipmentId)} onClick={() => void runValidation()}>{busy === 'validate' ? 'Validating…' : 'Validate hierarchy'}</Button><Button variant="outline" disabled={loading || busy !== ''} onClick={() => void refresh(shipmentId || undefined)}><RefreshCw className="mr-2 h-4 w-4" />Refresh data</Button></div>
    </CardContent></Card>

    {validation && <Card><CardHeader><CardTitle>2. Validation summary</CardTitle><CardDescription>{validation.valid ? 'The selected records are ready for exchange.' : 'Fix the listed records and validate again before generating files.'}</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">{Object.entries(validation.counts || {}).map(([name, count]) => <div className="rounded-md border p-3" key={name}><div className="text-xs uppercase text-gray-500">{name}</div><div className="text-xl font-semibold">{count as any}</div></div>)}<div className="rounded-md border p-3"><div className="text-xs uppercase text-gray-500">Valid records</div><div className="text-xl font-semibold">{validRecordCount}</div></div><div className="rounded-md border p-3"><div className="text-xs uppercase text-gray-500">Invalid rows</div><div className="text-xl font-semibold">{validation.errors?.length || 0}</div></div><div className="rounded-md border p-3"><div className="text-xs uppercase text-gray-500">Missing hierarchy</div><div className="text-xl font-semibold">{(validation.errors || []).filter((item: any) => ['incomplete_hierarchy','empty_pallet'].includes(item.code)).length}</div></div><div className="rounded-md border p-3"><div className="text-xs uppercase text-gray-500">Duplicate rows</div><div className="text-xl font-semibold">{validation.duplicates || 0}</div></div></div>
      {validation.errors?.length ? <><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Row</th><th className="p-2">Field</th><th className="p-2">Problem</th></tr></thead><tbody>{validation.errors.map((item: any, index: number) => <tr className="border-b" key={`${item.row}-${item.field}-${index}`}><td className="p-2">{item.row || '—'}</td><td className="p-2">{item.field}</td><td className="p-2">{item.message}</td></tr>)}</tbody></table></div><Button size="sm" variant="outline" onClick={() => saveText('kenya-validation-errors.csv', ['row,field,code,message', ...validation.errors.map((item: any) => [item.row,item.field,item.code,item.message].map((value: unknown) => `"${String(value ?? '').replaceAll('"','""')}"`).join(','))].join('\r\n'))}><Download className="mr-2 h-4 w-4" />Download validation error CSV</Button></> : <p className="text-sm text-emerald-700">No validation errors found.</p>}
    </CardContent></Card>}

    <Card><CardHeader><CardTitle>3. Generate files</CardTitle><CardDescription>Each file is stored with its checksum, adapter version, request ID, and download audit history. Generation validates again on the server.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="flex flex-wrap gap-2">{FILE_TYPES.map((type) => <Button key={type.id} disabled={busy !== '' || !validation?.valid || !data?.permissions?.canExport || !skuId || !batch || (data?.permissions?.requiresShipment && !shipmentId)} onClick={() => void generate(type.id)}>{busy === type.id ? 'Generating…' : `Generate ${type.label}`}</Button>)}<Button variant="outline" disabled={busy !== '' || !validation?.valid || !data?.permissions?.canExport || !skuId || !batch || (data?.permissions?.requiresShipment && !shipmentId)} onClick={() => void downloadAllZip()}><FileArchive className="mr-2 h-4 w-4" />{busy === 'zip' ? 'Building ZIP…' : 'Download all files as ZIP'}</Button></div>
      {Object.entries(uncertainIds).map(([type, id]) => <div key={type} className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Network result for {fileLabel(type)} is uncertain. Request ID <code>{id}</code> is safe to retry.<Button size="sm" variant="outline" className="ml-3" disabled={busy !== ''} onClick={() => void generate(type, id)}>Retry same request</Button></div>)}
      {generated.map((item) => <div className="rounded-md border p-3" key={item.id}><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="font-medium">{item.file_name}</div><div className="text-xs text-gray-500">{fileLabel(item.file_type)} · {item.adapter_version} · {item.row_count} rows/events · {new Date(item.created_at).toLocaleString()}</div><div className="break-all font-mono text-xs text-gray-500">SHA-256 {item.checksum_sha256}</div><div className="font-mono text-xs">Request ID: {item.request_id}</div></div><Button size="sm" variant="outline" onClick={() => void downloadZipFromHistory(item)}><Download className="mr-2 h-4 w-4" />Download</Button></div></div>)}
    </CardContent></Card>

    <Card><CardHeader><CardTitle>4. Manual TrustTags upload</CardTitle><CardDescription>RxTrace generates files only. It does not send files or credentials to TrustTags.</CardDescription></CardHeader><CardContent><ol className="list-decimal space-y-2 pl-5 text-sm"><li>Download the generated TrustTags CSV.</li><li>Sign in to the TrustTags portal and upload the file manually.</li><li>Download the TrustTags response or reconciliation CSV.</li><li>Return here and attach the response to its source export for preview.</li></ol><p className="mt-4 text-xs text-gray-500">Live TrustTags API submission is not included because official API documentation and credentials were not provided.</p></CardContent></Card>

    {data?.permissions?.canConfigure && <Card><CardHeader><CardTitle>TrustTags CSV column mapping</CardTitle><CardDescription>These headers are saved as a versioned company profile and copied into each export manifest.</CardDescription></CardHeader><CardContent className="space-y-3"><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{fieldNames.map((field) => <div key={field}><Label>{field}</Label><Input value={mapping[field] || ''} onChange={(event) => setMapping((old) => ({ ...old, [field]: event.target.value }))} /></div>)}</div><Button disabled={busy !== ''} onClick={() => void saveMapping()}>{busy === 'mapping' ? 'Saving…' : 'Save mapping'}</Button></CardContent></Card>}

    <Card><CardHeader><CardTitle>5. Import a TrustTags response</CardTitle><CardDescription>Choose a generated TrustTags CSV as the source. Every response row is previewed and saved with its acceptance or rejection reason.</CardDescription></CardHeader><CardContent className="space-y-3"><input ref={uploadInput} className="hidden" type="file" accept=".csv,text/csv" onChange={(event) => void uploadResponse(selectedSource.current, event.target.files?.[0])} />
      <div className="flex flex-wrap gap-2">{exports.filter((item) => item.file_type === 'trusttags_csv').map((item) => <Button key={item.id} variant="outline" disabled={!data?.permissions?.canImport || busy !== ''} onClick={() => { selectedSource.current = item.id; uploadInput.current?.click(); }}><Upload className="mr-2 h-4 w-4" />Upload response for {item.file_name}</Button>)}{!exports.some((item) => item.file_type === 'trusttags_csv') && <p className="text-sm text-gray-500">Generate a TrustTags CSV before importing a response.</p>}{uncertainImport && <Button variant="outline" disabled={busy !== ''} onClick={() => void uploadResponse(uncertainImport.sourceExportId, undefined, uncertainImport)}>Retry same import request</Button>}</div>
      {preview && <div className="space-y-3 rounded-md border p-4"><div><div className="font-medium">Preview: {preview.sourceFileName}</div><div className="text-xs text-gray-500">Source export {preview.session?.source_export_id} · Request {preview.session?.request_id}</div></div><div className="grid grid-cols-2 gap-2 md:grid-cols-4">{['accepted','rejected','duplicate','unknown'].map((status) => <div className="rounded border p-2 text-sm" key={status}>{status}: {preview.counts[status] || 0}</div>)}</div>{[...preview.headerErrors, ...preview.parseErrors.map((item) => `Row ${item.row}: ${item.message}`)].map((item, index) => <Alert className="border-amber-300 bg-amber-50" key={`${item}-${index}`}><AlertDescription>{item}</AlertDescription></Alert>)}<ReconciliationTable rows={preview.rows.slice(0, 100)} /><p className="text-xs text-gray-500">Showing the first 100 rows. All {preview.rows.length} parsed rows are retained in the preview.</p><Button disabled={busy !== ''} onClick={() => void commitImport(preview.session.id)}>{busy === `commit-${preview.session?.id}` ? 'Saving…' : 'Confirm and save results'}</Button></div>}
    </CardContent></Card>

    <Card><CardHeader><CardTitle>6. Export and import history</CardTitle><CardDescription>Company-scoped audit records, checksums, request IDs, status changes, and downloads.</CardDescription></CardHeader><CardContent className="space-y-5">
      <div className="grid gap-2 md:grid-cols-4 xl:grid-cols-8"><Input placeholder="File or request ID" value={exportFilter.query} onChange={(event) => setExportFilter((old) => ({ ...old, query: event.target.value }))} /><Select value={exportFilter.status} onValueChange={(value) => setExportFilter((old) => ({ ...old, status: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All statuses</SelectItem>{['ready_for_download','downloaded','uploaded_externally','response_pending','reconciliation_imported','partially_accepted','accepted','rejected','failed'].map((value) => <SelectItem key={value} value={value}>{value.replaceAll('_',' ')}</SelectItem>)}</SelectContent></Select><Select value={exportFilter.type} onValueChange={(value) => setExportFilter((old) => ({ ...old, type: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All file types</SelectItem>{FILE_TYPES.map((type) => <SelectItem key={type.id} value={type.id}>{type.label}</SelectItem>)}</SelectContent></Select><Select value={exportFilter.sku} onValueChange={(value) => setExportFilter((old) => ({ ...old, sku: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All SKUs</SelectItem>{skus.map((sku: any) => <SelectItem key={sku.id} value={sku.id}>{sku.code}</SelectItem>)}</SelectContent></Select><Input placeholder="Batch" value={exportFilter.batch} onChange={(event) => setExportFilter((old) => ({ ...old, batch: event.target.value }))} /><Select value={exportFilter.shipment} onValueChange={(value) => setExportFilter((old) => ({ ...old, shipment: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All shipments</SelectItem>{shipments.map((item: any) => <SelectItem key={item.id} value={item.id}>{item.shipment_number}</SelectItem>)}</SelectContent></Select><Input placeholder="Created by user ID" value={exportFilter.createdBy} onChange={(event) => setExportFilter((old) => ({ ...old, createdBy: event.target.value }))} /><div className="grid grid-cols-2 gap-2"><Input aria-label="From date" type="date" value={exportFilter.from} onChange={(event) => setExportFilter((old) => ({ ...old, from: event.target.value }))} /><Input aria-label="To date" type="date" value={exportFilter.to} onChange={(event) => setExportFilter((old) => ({ ...old, to: event.target.value }))} /></div></div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b"><th className="p-2">File / type</th><th className="p-2">Status</th><th className="p-2">SKU / batch</th><th className="p-2">Checksum / count</th><th className="p-2">Created / request</th><th className="p-2">Actions</th></tr></thead>
          <tbody>{filteredExports.map((item) => (
            <FragmentExportRow
              key={item.id}
              item={item}
              sku={skus.find((entry: any) => entry.id === item.sku_id)}
              events={(data?.exportEvents || []).filter((entry: any) => entry.manifest_id === item.id)}
              downloads={(data?.exportDownloads || []).filter((entry: any) => entry.manifest_id === item.id)}
              expanded={detailId === item.id}
              onDetails={() => setDetailId(detailId === item.id ? '' : item.id)}
              onDownload={() => void downloadZipFromHistory(item)}
              onStatus={(status: 'uploaded_externally' | 'response_pending') => void updateExportStatus(item.id, status)}
              canExport={Boolean(data?.permissions?.canExport)}
              canDownload={Boolean(data?.permissions?.canDownload)}
            />
          ))}</tbody>
        </table>
        {!filteredExports.length && <p className="py-5 text-sm text-gray-500">No exports match those filters.</p>}
      </div>

      <div className="space-y-3 border-t pt-4"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">Response imports</h3><div className="flex gap-2"><Input placeholder="File or request ID" value={importFilter.query} onChange={(event) => setImportFilter((old) => ({ ...old, query: event.target.value }))} /><Select value={importFilter.status} onValueChange={(value) => setImportFilter((old) => ({ ...old, status: value }))}><SelectTrigger className="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All import statuses</SelectItem>{['previewed','accepted','partially_accepted','rejected','failed'].map((value) => <SelectItem key={value} value={value}>{value.replaceAll('_',' ')}</SelectItem>)}</SelectContent></Select></div></div><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Source file</th><th className="p-2">Status</th><th className="p-2">Accepted / rejected / duplicate / unknown</th><th className="p-2">Created / request</th><th className="p-2">Actions</th></tr></thead><tbody>{filteredImports.map((item) => <tr className="border-b align-top" key={item.id}><td className="p-2">{item.source_file_name}<div className="text-xs text-gray-500">Export {item.source_export_id}</div></td><td className="p-2">{item.status.replaceAll('_',' ')}</td><td className="p-2">{item.accepted_count} / {item.rejected_count} / {item.duplicate_count} / {item.unknown_count}<div className="text-xs text-gray-500">{item.row_count} response rows</div></td><td className="p-2">{new Date(item.created_at).toLocaleString()}<div className="font-mono text-xs">{item.request_id}</div></td><td className="space-y-1 p-2"><Button size="sm" variant="outline" onClick={() => void viewImport(item.id)} disabled={busy !== ''}>View rows</Button>{data?.permissions?.canDownload && <Button size="sm" variant="outline" asChild><a href={`/api/kenya-trusttags/imports/${item.id}/report`} download>Download report</a></Button>}{item.status === 'previewed' && data?.permissions?.canImport && <Button size="sm" onClick={() => void commitImport(item.id)} disabled={busy !== ''}>Confirm and save</Button>}</td></tr>)}</tbody></table>{!filteredImports.length && <p className="py-5 text-sm text-gray-500">No response imports match those filters.</p>}</div></div>
      {viewedImport && <div className="space-y-3 rounded-md border p-4"><div className="flex items-center justify-between"><h3 className="font-semibold">Import rows · page {viewedImport.page} · {viewedImport.totalRows} total</h3><div className="flex gap-2"><Button size="sm" variant="outline" disabled={viewedImport.page <= 1} onClick={() => void viewImport(viewedImport.id, viewedImport.page - 1)}>Previous</Button><Button size="sm" variant="outline" disabled={viewedImport.page * 100 >= viewedImport.totalRows} onClick={() => void viewImport(viewedImport.id, viewedImport.page + 1)}>Next</Button></div></div><ReconciliationTable rows={viewedImport.rows} /></div>}
    </CardContent></Card>
  </div>;
}

function FragmentExportRow(props: { item: ExportRow; sku?: any; events: any[]; downloads: any[]; expanded: boolean; onDetails: () => void; onDownload: () => void; onStatus: (status: 'uploaded_externally' | 'response_pending') => void; canExport: boolean; canDownload: boolean }) {
  const { item, sku, events, downloads } = props;
  return <>
    <tr className="border-b align-top">
      <td className="p-2"><div className="font-medium">{item.file_name}</div><div className="text-xs text-gray-500">{fileLabel(item.file_type)} · {item.adapter_version}</div></td>
      <td className="p-2">{item.status.replaceAll('_', ' ')}<div className="text-xs text-gray-500">{item.download_count} download(s)</div></td>
      <td className="p-2">{sku?.code || item.sku_id || '—'}<div>{item.batch || '—'}</div></td>
      <td className="max-w-xs break-all p-2 font-mono text-xs">{item.checksum_sha256}<div>{item.row_count} rows/events</div></td>
      <td className="p-2">{new Date(item.created_at).toLocaleString()}<div className="font-mono text-xs">{item.request_id}</div><div className="text-xs text-gray-500">Created by {item.created_by}</div></td>
      <td className="space-y-1 p-2">{props.canDownload && <Button size="sm" variant="outline" onClick={props.onDownload}><Download className="mr-1 h-3 w-3" />Download</Button>}<Button size="sm" variant="outline" onClick={props.onDetails}>{props.expanded ? 'Hide details' : 'View details'}</Button>{['ready_for_download','downloaded'].includes(item.status) && <Button size="sm" variant="outline" disabled={!props.canExport} onClick={() => props.onStatus('uploaded_externally')}>Mark uploaded</Button>}{['downloaded','uploaded_externally'].includes(item.status) && <Button size="sm" variant="outline" disabled={!props.canExport} onClick={() => props.onStatus('response_pending')}>Response pending</Button>}</td>
    </tr>
    {props.expanded && <tr className="border-b bg-gray-50"><td colSpan={6} className="p-4"><div className="grid gap-4 md:grid-cols-2"><div><h4 className="font-medium">Export details</h4><dl className="mt-2 space-y-1 break-all text-xs"><div>Export ID: {item.id}</div><div>SKU ID: {item.sku_id || '—'}</div><div>Shipment ID: {item.shipment_id || '—'}</div><div>Country / provider: KE / trusttags-file</div><div>Created by: {item.created_by}</div><div>Created: {new Date(item.created_at).toLocaleString()}</div><div>Last downloaded: {item.last_downloaded_at ? new Date(item.last_downloaded_at).toLocaleString() : 'Never'}</div><div>Metadata: {JSON.stringify(item.metadata)}</div></dl></div><div><h4 className="font-medium">Audit history</h4><div className="mt-2 max-h-40 space-y-2 overflow-auto text-xs">{events.map((event) => <div className="border-l-2 pl-2" key={event.id}>{event.event_type.replaceAll('_',' ')} · {event.from_status || '—'} → {event.to_status} · {new Date(event.created_at).toLocaleString()} · {event.actor_id}</div>)}{downloads.map((download) => <div className="border-l-2 border-blue-400 pl-2" key={download.id}>Downloaded · {new Date(download.downloaded_at).toLocaleString()} · {download.downloaded_by}</div>)}{!events.length && !downloads.length && <p>No audit events found.</p>}</div></div></div></td></tr>}
  </>;
}

function ReconciliationTable({ rows }: { rows: any[] }) {
  return <div className="max-h-[28rem] overflow-auto"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-white"><tr className="border-b"><th className="p-2">Row</th><th className="p-2">Identifier</th><th className="p-2">SKU / batch</th><th className="p-2">Level / parent</th><th className="p-2">Outcome</th><th className="p-2">Reason</th></tr></thead><tbody>{rows.map((row, index) => <tr className="border-b align-top" key={row.id || `${row.row}-${index}`}><td className="p-2">{row.row_number || row.row}</td><td className="p-2 font-mono">{row.record_identifier || row.recordId || '—'}</td><td className="p-2">{row.sku || '—'} / {row.batch || '—'}</td><td className="p-2">{row.packaging_level || row.packagingLevel || '—'} / {row.parent_sscc || row.parentSscc || '—'}</td><td className="p-2">{row.outcome || row.status}</td><td className="p-2">{row.rejection_code || row.rejectionCode ? `${row.rejection_code || row.rejectionCode}: ` : ''}{row.rejection_message || row.rejectionMessage || '—'}</td></tr>)}</tbody></table>{!rows.length && <p className="p-4 text-sm text-gray-500">No response rows were found.</p>}</div>;
}
