'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import Link from 'next/link';
import { createIdempotencyKey } from '@/lib/http/idempotencyKey';
import { UnitGenerationRecovery } from '@/components/codeGeneration/UnitGenerationRecovery';
import { clearUnitGenerationAttempt, createUnitGenerationAttempt, markUnitGenerationAttemptUncertain, readUnitGenerationAttempt, type UnitGenerationAttempt } from '@/lib/codeGeneration/browserAttempt';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, CheckCircle, Download, Package, Printer } from 'lucide-react';
import QRCodeComponent from '@/components/custom/QRCodeComponent';
import DataMatrixComponent from '@/components/custom/DataMatrixComponent';
import { useSubscriptionSummary } from '@/lib/hooks/useSubscriptionSummary';
import { exportLabels as exportLabelsUtil, LabelData } from '@/lib/labelExporter';
import { LABEL_CODE_TYPE_OPTIONS, normalizeLabelCodeType, type LabelCodeType } from '@/lib/labelCodeType';
import { serializeUnitCodesCsv } from '@/lib/serialization/csv';
import { validateGTIN } from '@/lib/gs1/gtin';

type UnitSkuMaster = {
  id: string;
  sku_code: string;
  sku_name?: string;
  gtin: string | null;
  batch: string;
  expiry: string;
  mfd: string | null;
  mrp: string | null;
  created_at: string;
};

type GeneratedUnit = {
  id: string;
  serial: string;
  payload: string;
  codeMode: 'GS1' | 'PIC';
  codeType: LabelCodeType;
  skuCode: string;
  gtin: string | null;
  batch: string;
  expiry: string;
  generationBatchId: string;
};

const MAX_CODES_PER_REQUEST = 1000;
const MAX_CODES_PER_ROW = 1000;

function getApiErrorMessage(payload: any, fallback: string) {
  const code = payload?.error?.code;
  if (code === 'OPERATION_IN_PROGRESS') return 'This request is already processing. Keep the same request ID and retry after the status changes.';
  if (code === 'OPERATION_RECONCILIATION_REQUIRED') return 'The request outcome is being reconciled. Retry with the same request ID; do not start a new generation.';
  if (code === 'OPERATION_RETRYABLE' || code === 'GENERATION_FAILED' || code === 'REQUEST_ALREADY_FAILED') return 'This generation did not complete. Start a new request to try again.';
  if (code === 'OPERATION_UNAVAILABLE') return 'The request could not be claimed. Retry the same action with its existing request ID.';
  if (payload?.error && typeof payload.error === 'object' && typeof payload.error.message === 'string') {
    return payload.error.message;
  }
  if (typeof payload?.error === 'string' && payload.error.trim()) {
    return payload.error;
  }
  if (typeof payload?.message === 'string' && payload.message.trim()) {
    return payload.message;
  }
  return fallback;
}

function toLabelData(items: GeneratedUnit[]): LabelData[] {
  return items.map((item) => ({
    id: item.id,
    payload: item.payload,
    codeType: item.codeType,
    displayText: `${item.skuCode} | Batch: ${item.batch} | Serial: ${item.serial}`,
    metadata: {
      skuCode: item.skuCode,
      gtin: item.gtin,
      batch: item.batch,
      expiry: item.expiry,
    },
  }));
}

function formatDate(value: string | null | undefined) {
  if (!value) return 'N/A';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function UnitCodeGenerationPage() {
  const pendingRequest = useRef<UnitGenerationAttempt | null>(null);
  const inFlight = useRef(false);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [attemptStatus, setAttemptStatus] = useState<'idle' | 'processing' | 'reconciliation' | 'failed'>('idle');
  const { data: entitlementSummary } = useSubscriptionSummary();
  const generationDecision = entitlementSummary?.decisions?.generation;
  const subscriptionActive = entitlementSummary?.subscriptionStatus?.status === 'active';
  const scheduledToEnd =
    subscriptionActive &&
    entitlementSummary?.subscriptionStatus?.source === 'subscription' &&
    entitlementSummary?.subscriptionStatus?.rawStatus === 'cancelled' &&
    entitlementSummary?.subscription?.cancel_at_period_end;
  const canGenerate = generationDecision
    ? !generationDecision.blocked
    : subscriptionActive;
  const generationBlockMessage =
    generationDecision?.code === 'QUOTA_EXHAUSTED'
      ? 'Generation is disabled because your available code quota is exhausted.'
      : 'Generation is disabled. An active subscription with available quota is required.';

  const [items, setItems] = useState<UnitSkuMaster[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [skuCodeSelection, setSkuCodeSelection] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [codeType, setCodeType] = useState<LabelCodeType>('DATAMATRIX');
  const [complianceProfile, setComplianceProfile] = useState<'universal' | 'kenya'>('universal');
  const [productRegistration, setProductRegistration] = useState('');
  const [complianceAck, setComplianceAck] = useState(false);
  const [generated, setGenerated] = useState<GeneratedUnit[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState('');

  useEffect(() => {
    const saved = readUnitGenerationAttempt(window.localStorage);
    if (!saved) return;
    if (saved.outcome !== 'uncertain') {
      clearUnitGenerationAttempt(window.localStorage);
      return;
    }
    pendingRequest.current = saved;
    setActiveRequestId(saved.requestId);
    setAttemptStatus('reconciliation');
    setError('A previous request did not return a confirmed result. You can edit the form and resolve the saved request separately.');
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      setLoadingMaster(true);
      try {
        const res = await fetch(`/api/skus?scope=unit_master${complianceProfile === 'kenya' ? '&gtin_only=true' : ''}`, { cache: 'no-store', signal: controller.signal });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(getApiErrorMessage(out, 'Failed to load SKU Master'));
        }
        const nextItems = Array.isArray(out?.items) ? (out.items as UnitSkuMaster[]) : [];
        setItems(complianceProfile === 'kenya'
          ? nextItems.filter((item) => item.gtin && validateGTIN(item.gtin).valid)
          : nextItems);
      } catch (err: any) {
        if (err?.name !== 'AbortError') setError(err?.message || 'Failed to load SKU Master');
      } finally {
        if (!controller.signal.aborted) setLoadingMaster(false);
      }
    })();
    return () => controller.abort();
  }, [complianceProfile]);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) || null,
    [items, selectedId]
  );
  const skuChoices = useMemo(() => [...new Set(items.map((item) => item.sku_code))], [items]);
  const selectedSkuCode = selected?.sku_code || skuCodeSelection;
  const batchChoices = useMemo(
    () => items.filter((item) => item.sku_code === selectedSkuCode),
    [items, selectedSkuCode]
  );

  function handleProfileChange(value: 'universal' | 'kenya') {
    if (value === complianceProfile) return;
    setSelectedId('');
    setSkuCodeSelection('');
    setItems([]);
    setProductRegistration('');
    setComplianceAck(false);
    setError(null);
    setSuccess(null);
    setComplianceProfile(value);
  }

  const singleLimitError =
    quantity > MAX_CODES_PER_ROW
      ? `Per entry limit exceeded. Maximum ${MAX_CODES_PER_ROW.toLocaleString()} codes per entry.`
      : quantity > MAX_CODES_PER_REQUEST
        ? `Per request limit exceeded. Maximum ${MAX_CODES_PER_REQUEST.toLocaleString()} codes per request.`
        : null;

  async function handleGenerate(retry = false) {
    if (inFlight.current) return;
    setError(null);
    setSuccess(null);

    if (!retry && !canGenerate) {
      setError(generationBlockMessage);
      return;
    }
    if (!retry && !selected) {
      setError('Select a SKU Master record first.');
      return;
    }
    if (!retry && !complianceAck) {
      setError('You must confirm compliance to generate codes.');
      return;
    }
    if (!retry && (!Number.isInteger(quantity) || quantity <= 0)) {
      setError('Quantity must be a positive integer.');
      return;
    }
    if (!retry && singleLimitError) {
      setError(singleLimitError);
      return;
    }
    if (!retry && selected) {
      if (complianceProfile !== 'universal' && (!selected.gtin || !selected.batch)) {
        setError('This compliance profile requires a valid GTIN and linked batch.');
        return;
      }
      if (selected.gtin && !validateGTIN(selected.gtin).valid) {
        setError(validateGTIN(selected.gtin).error || 'Enter a valid numeric GS1 GTIN before generation.');
        return;
      }
    }
    if (!retry && pendingRequest.current) {
      setError('A previous request has an uncertain result. Resolve that exact request before submitting another generation. Your form remains editable.');
      return;
    }

    try {
      inFlight.current = true;
      setGenerating(true);
      let scope: { plant_id?: string | null; line_id?: string | null } = {};
      try { scope = JSON.parse(window.localStorage.getItem('rxtrace:operational-context') || '{}'); } catch { scope = {}; }
      if (!retry && (!scope.plant_id || !scope.line_id)) throw new Error('Select an assigned plant and production line in the work area above before generating codes.');
      const input = {
        unit_sku_master_id: selected?.id || '',
        quantity,
        code_type: codeType,
        compliance_profile: complianceProfile,
        product_registration: productRegistration.trim() || null,
        compliance_ack: true,
        plant_id: scope.plant_id || null,
        production_line_id: scope.line_id || null,
      };
      const attempt = retry
        ? pendingRequest.current || readUnitGenerationAttempt(window.localStorage)
        : createUnitGenerationAttempt(window.localStorage, input, createIdempotencyKey);
      if (!attempt) throw new Error('The saved request is unavailable. Contact support with the displayed Request ID.');
      const trackedAttempt = retry ? attempt : markUnitGenerationAttemptUncertain(window.localStorage, attempt);
      pendingRequest.current = trackedAttempt;
      if (!retry) {
        setActiveRequestId(trackedAttempt.requestId);
        setAttemptStatus('processing');
      }
      const res = await fetch('/api/unit/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': trackedAttempt.requestId,
        },
        body: trackedAttempt.body,
      });

      const parsed = await res.json().catch(() => null);
      const out = parsed || {};
      if (!res.ok) {
        const uncertain = ['OPERATION_IN_PROGRESS', 'OPERATION_RECONCILIATION_REQUIRED', 'OPERATION_UNAVAILABLE'].includes(out?.error?.code)
          || (res.status >= 500 && parsed === null);
        if (uncertain) {
          const saved = markUnitGenerationAttemptUncertain(window.localStorage, trackedAttempt);
          pendingRequest.current = saved;
          setActiveRequestId(saved.requestId);
          setAttemptStatus('reconciliation');
        } else {
          clearUnitGenerationAttempt(window.localStorage);
          pendingRequest.current = null;
          setActiveRequestId(null);
          setAttemptStatus('failed');
        }
        setError(getApiErrorMessage(out, 'Unable to generate unit codes right now. Please try again.'));
        return;
      }

      const responseItems = Array.isArray(out?.data?.items)
        ? out.data.items
        : Array.isArray(out?.items)
          ? out.items
          : null;

      if (out?.success !== true || !responseItems || responseItems.length === 0) {
        const saved = markUnitGenerationAttemptUncertain(window.localStorage, trackedAttempt);
        pendingRequest.current = saved;
        setActiveRequestId(saved.requestId);
        setAttemptStatus('reconciliation');
        throw new Error('Unit code generation failed. Invalid response format.');
      }

      const nextItems: GeneratedUnit[] = responseItems.map((item: any, index: number) => {
        const codeMode = (item?.code_mode === 'PIC' ? 'PIC' : 'GS1') as 'GS1' | 'PIC';
        return {
          id: `${selected?.id || attempt.requestId}-${Date.now()}-${index}`,
          serial: String(item?.serial ?? ''),
          payload: String(item?.payload ?? item?.gs1 ?? ''),
          codeMode,
          codeType,
          skuCode: selected?.sku_code || '',
          gtin: selected?.gtin || null,
          batch: selected?.batch || '',
          expiry: selected?.expiry || '',
          generationBatchId: String(out?.data?.generation_batch_id || out?.generation_batch_id || ''),
        };
      });

      clearUnitGenerationAttempt(window.localStorage);
      pendingRequest.current = null;
      setActiveRequestId(null);
      setAttemptStatus('idle');
      setGenerated((prev) => [...prev, ...nextItems]);
      setSuccess(
        `Generated ${nextItems.length} unit code(s) successfully${out?.data?.batch_no ? ` in batch ${out.data.batch_no}` : ''} using ${selected?.gtin ? 'GS1' : 'PIC'} mode from SKU Master. Request ID: ${attempt.requestId}.`
      );
    } catch (err: any) {
      const saved = retry
        ? pendingRequest.current || readUnitGenerationAttempt(window.localStorage)
        : readUnitGenerationAttempt(window.localStorage);
      if (saved) {
        const uncertain = markUnitGenerationAttemptUncertain(window.localStorage, saved);
        pendingRequest.current = uncertain;
        setActiveRequestId(uncertain.requestId);
        setAttemptStatus('reconciliation');
      } else {
        pendingRequest.current = null;
        setActiveRequestId(null);
        setAttemptStatus('failed');
      }
      setError(err?.message || 'Unable to generate unit codes right now. Please retry.');
    } finally {
      setGenerating(false);
      inFlight.current = false;
    }
  }

  async function handleExport(format: 'PDF' | 'PNG' | 'ZPL' | 'EPL' | 'ZIP' | 'PRINT') {
    if (generated.length === 0) return;
    try {
      await exportLabelsUtil(
        toLabelData(generated),
        format,
        `unit_labels_${new Date().toISOString().split('T')[0].replace(/-/g, '')}.${format.toLowerCase()}`
      );
      const manifestFormat = format === 'ZIP' || format === 'PRINT' ? 'png' : format.toLowerCase();
      await fetch('/api/print/manifests', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: manifestFormat, item_count: generated.length }),
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to export generated labels.');
    }
  }

  function handleCsvExport() {
    if (!generated.length) return;
    const csv = serializeUnitCodesCsv(generated.map((item) => ({ ...item, mfd: selected?.mfd })));
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `unit_serials_${new Date().toISOString().slice(0, 10)}.csv`; anchor.click(); URL.revokeObjectURL(url);
    void fetch('/api/print/manifests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format: 'csv', item_count: generated.length }) });
  }

  const latestGenerated = generated[generated.length - 1];
  const latestBatchUnits = latestGenerated ? generated.filter((item) => item.generationBatchId === latestGenerated.generationBatchId) : [];
  const printCenterHref = latestGenerated
    ? `/dashboard/operations/print-center?sku_code=${encodeURIComponent(latestGenerated.skuCode)}&batch=${encodeURIComponent(latestGenerated.batch)}&level=unit&quantity=${latestBatchUnits.length}&generation_batch_id=${encodeURIComponent(latestGenerated.generationBatchId)}`
    : '/dashboard/operations/print-center';

  async function handleExternalImport(file: File) {
    setImportStatus('Validating external serial file…');
    Papa.parse<Record<string, string>>(file, {
      header: true, skipEmptyLines: true,
      complete: async ({ data, errors, meta }) => {
        if (errors.length || !meta.fields?.length) { setImportStatus(errors[0]?.message || 'CSV header row is required.'); return; }
        const required = ['sku_code', 'gtin', 'batch', 'expiry_date', 'serial_number'];
        const present = new Set(meta.fields.map((field) => field.trim().toLowerCase()));
        if (required.some((field) => !present.has(field))) { setImportStatus(`Required CSV columns: ${required.join(', ')}`); return; }
        try {
          const res = await fetch('/api/erp/ingest/unit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': createIdempotencyKey() }, body: JSON.stringify({ rows: data }) });
          const result = await res.json();
          if (!res.ok) throw new Error(result?.error || result?.message || 'External serial import failed');
          setImportStatus(`Imported ${result.imported ?? 0}; duplicates ${result.duplicates ?? 0}; invalid ${result.invalid ?? 0}. ERP ingestion mode and quota rules apply.`);
        } catch (error) { setImportStatus(error instanceof Error ? error.message : 'External serial import failed'); }
      },
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div><h1 className="text-3xl font-semibold text-gray-900 mb-1.5">Unit Code Generation</h1>
        <p className="text-sm text-gray-600">Select a SKU Master record, enter quantity, choose QR or DataMatrix, and generate unique serialized Unit codes.</p>
        </div><Button variant="outline" asChild><Link href="/dashboard/code-generation/unit/receive">Receive from TrustTags</Link></Button>
      </div>

      <Alert className="bg-blue-50 border-blue-200">
        <AlertDescription className="text-blue-800">
          Fixed Unit payload fields now come from SKU Master. If any payload-related value changes, create a new SKU Master record instead of editing an old one.
        </AlertDescription>
      </Alert>

      {scheduledToEnd && (
        <Alert className="bg-amber-50 border-amber-200">
          <AlertCircle className="h-4 w-4 text-amber-700" />
          <AlertDescription className="text-amber-800">
            Subscription access remains active until {formatDate(entitlementSummary?.subscription?.current_period_end)}.
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}{activeRequestId && <span className="mt-1 block font-mono text-xs">Request ID: {activeRequestId}</span>}</AlertDescription>
        </Alert>
      )}

      {activeRequestId && (
        <UnitGenerationRecovery requestId={activeRequestId} status={attemptStatus} generating={generating}
          onCopy={() => void navigator.clipboard.writeText(activeRequestId)}
          onRetry={() => void handleGenerate(true)} />
      )}

      {success && (
        <Alert className="bg-green-50 border-green-200">
          <CheckCircle className="h-4 w-4 text-green-600" />
          <AlertDescription className="text-green-800">{success}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <Card className="border-gray-200">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">Generate Unit Codes</CardTitle>
              <CardDescription>SKU Master provides the fixed product fields. Quantity, code type, and compliance stay request-time only.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="unit-sku-master">SKU Master *</Label>
                  <Select value={selectedSkuCode} onValueChange={(value) => { setSkuCodeSelection(value); setSelectedId(''); }} disabled={loadingMaster || items.length === 0}>
                    <SelectTrigger id="unit-sku-master">
                      <SelectValue placeholder={loadingMaster ? 'Loading SKU Master...' : 'Select SKU Master'} />
                    </SelectTrigger>
                    <SelectContent>
                      {skuChoices.map((skuCode) => {
                        const item = items.find((row) => row.sku_code === skuCode)!;
                        return <SelectItem key={skuCode} value={skuCode}>
                          {item.sku_name || item.sku_code} ({item.sku_code})
                        </SelectItem>
                      })}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="unit-batch">Batch *</Label>
                  <Select value={selectedId} onValueChange={setSelectedId} disabled={loadingMaster || !selectedSkuCode}>
                    <SelectTrigger id="unit-batch"><SelectValue placeholder={!selectedSkuCode ? 'Select a SKU first' : 'Select batch'} /></SelectTrigger>
                    <SelectContent>
                      {batchChoices.map((item) => <SelectItem key={item.id} value={item.id}>{item.batch} | Expiry: {item.expiry}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="quantity">Quantity *</Label>
                  <Input
                    id="quantity"
                    type="number"
                    min="1"
                    max={MAX_CODES_PER_ROW}
                    value={quantity}
                    onChange={(e) => setQuantity(parseInt(e.target.value, 10) || 1)}
                  />
                  <p className={`text-xs mt-1 ${singleLimitError ? 'text-red-600' : 'text-gray-500'}`}>
                    Limit: up to {MAX_CODES_PER_ROW.toLocaleString()} per request.
                  </p>
                </div>

                <div>
                  <Label htmlFor="unit-code-type">Code Type *</Label>
                  <Select value={codeType} onValueChange={(value) => setCodeType(normalizeLabelCodeType(value))}>
                    <SelectTrigger id="unit-code-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LABEL_CODE_TYPE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="compliance-profile">Compliance profile</Label>
                  <Select value={complianceProfile} onValueChange={(value: 'universal' | 'kenya') => handleProfileChange(value)}>
                    <SelectTrigger id="compliance-profile"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="universal">Universal GS1</SelectItem><SelectItem value="kenya">Kenya configurable profile</SelectItem></SelectContent>
                  </Select>
                </div>
                {complianceProfile === 'kenya' && <div><Label htmlFor="kenya-reg">Kenya product registration identifier *</Label><Input id="kenya-reg" value={productRegistration} onChange={(event) => setProductRegistration(event.target.value)} maxLength={80} placeholder="Enter approved product registration ID" /></div>}
              </div>

              {selected ? (
                <div className="p-4 bg-gray-50 border border-gray-200 rounded-lg">
                  <h3 className="text-sm font-semibold text-gray-900 mb-3">Selected SKU Master Values</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                    <div><span className="text-gray-500">SKU:</span> <span className="font-medium text-gray-900">{selected.sku_name || selected.sku_code} ({selected.sku_code})</span></div>
                    <div><span className="text-gray-500">Mode:</span> <span className="font-medium text-gray-900">{selected.gtin ? 'GS1' : 'PIC'}</span></div>
                    <div><span className="text-gray-500">GTIN:</span> <span className="font-mono text-gray-900">{selected.gtin || 'Not present'}</span></div>
                    <div><span className="text-gray-500">Batch:</span> <span className="font-medium text-gray-900">{selected.batch}</span></div>
                    <div><span className="text-gray-500">Expiry:</span> <span className="font-medium text-gray-900">{formatDate(selected.expiry)}</span></div>
                    <div><span className="text-gray-500">MFD:</span> <span className="font-medium text-gray-900">{formatDate(selected.mfd)}</span></div>
                    <div><span className="text-gray-500">MRP:</span> <span className="font-medium text-gray-900">{selected.mrp || 'N/A'}</span></div>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                  No SKU Master records available yet.
                  <Button asChild variant="link" className="p-0 ml-2 h-auto">
                    <Link href="/dashboard/sku">Create SKU Master</Link>
                  </Button>
                </div>
              )}

              <Alert className="bg-slate-50 border-slate-200">
                <AlertDescription className="text-slate-800">
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={complianceAck}
                      onChange={(e) => setComplianceAck(e.target.checked)}
                      className="mt-1"
                    />
                    <span>I confirm I understand and accept the compliance responsibility for generated Unit codes.</span>
                  </label>
                </AlertDescription>
              </Alert>

              <Button
                type="button"
                onClick={() => void handleGenerate(false)}
                disabled={!canGenerate || generating || !selected || !complianceAck || !!singleLimitError}
                className="w-full bg-blue-600 hover:bg-blue-700"
              >
                {generating ? 'Generating...' : 'Generate Unit Codes'}
              </Button>
            </CardContent>
          </Card>
          <Card className="border-gray-200">
            <CardHeader><CardTitle className="text-lg font-semibold">External serial import</CardTitle><CardDescription>CSV imports use the existing ERP ingestion path and its current entitlement, audit, duplicate and company checks.</CardDescription></CardHeader>
            <CardContent className="space-y-3"><Input type="file" accept=".csv,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (file) void handleExternalImport(file); }} />
              <p className="text-xs text-gray-600">Required headers: sku_code, gtin, batch, expiry_date, serial_number. Unit ingestion must be enabled in ERP settings.</p>
              {importStatus && <p className="text-sm" role="status">{importStatus}</p>}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="border-gray-200">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">Generated Output</CardTitle>
              <CardDescription>{generated.length} unit code(s) generated in this session</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {generated.length === 0 ? (
                <div className="text-sm text-gray-600">Generated codes will appear here after creation.</div>
              ) : (
                <>
                  <div className="space-y-3">
                    {generated.slice(0, 5).map((item) => (
                      <div key={item.id} className="border border-gray-200 rounded-lg p-3 bg-white">
                        <div className="flex items-center gap-3">
                          <div className="w-24 h-24 bg-white border border-gray-100 flex items-center justify-center">
                            {item.codeType === 'QR' ? (
                              <QRCodeComponent value={item.payload} size={84} />
                            ) : (
                              <DataMatrixComponent value={item.payload} size={84} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-gray-900 truncate">{item.skuCode}</div>
                            <div className="text-xs text-gray-600">Mode: {item.codeMode}</div>
                            <div className="text-xs text-gray-600">Batch: {item.batch}</div>
                            <div className="text-xs text-gray-600 font-mono">Serial: {item.serial}</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {generated.length > 5 && (
                    <div className="text-xs text-gray-500">+ {generated.length - 5} more generated code(s)</div>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          <Card className="border-gray-200">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">Export</CardTitle>
              <CardDescription>Export or print the generated labels from this session.</CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3">
              <Button type="button" variant="outline" className="border-gray-300" disabled={generated.length === 0} onClick={() => void handleExport('PDF')}>
                <Download className="w-4 h-4 mr-2" />
                Download PDF
              </Button>
              <Button type="button" variant="outline" className="border-gray-300" disabled={generated.length === 0} onClick={handleCsvExport}>CSV</Button>
              <Button type="button" variant="outline" className="border-gray-300" disabled={generated.length === 0} onClick={() => void handleExport('PNG')}>
                <Package className="w-4 h-4 mr-2" />
                PNG
              </Button>
              <Button type="button" variant="outline" className="border-gray-300" disabled={generated.length === 0} onClick={() => void handleExport('ZPL')}>
                ZPL
              </Button>
              <Button type="button" variant="outline" className="border-gray-300" disabled={generated.length === 0} onClick={() => void handleExport('EPL')}>
                EPL
              </Button>
              <Button asChild type="button" variant="outline" className="border-gray-300 col-span-2" disabled={generated.length === 0}>
                <Link href={printCenterHref} aria-disabled={generated.length === 0}>
                  <Printer className="w-4 h-4 mr-2" />
                  Print in Print Center
                </Link>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
