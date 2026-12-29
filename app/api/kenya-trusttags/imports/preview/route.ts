import { createHash, randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { reconcileTrustTagsRows, TRUSTTAGS_FILE_PROFILE } from '@/lib/regulatory/adapters';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 100_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const normalized = (value: unknown) => String(value ?? '').trim();
const key = (value: unknown) => normalized(value).toLowerCase();

function parseCsv(text: string) {
  return Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: 'greedy', transformHeader: (header) => header.trim(), dynamicTyping: false });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  if (!access.canImport) return NextResponse.json({ success: false, error: 'Your role cannot import TrustTags responses.' }, { status: 403 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  const sourceExportId = normalized(form?.get('source_export_id'));
  if (!(file instanceof File) || !sourceExportId) return NextResponse.json({ success: false, error: 'Choose a TrustTags response CSV and its source export.' }, { status: 400 });
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) return NextResponse.json({ success: false, error: 'Response file must be between 1 byte and 10 MB.' }, { status: 413 });
  const admin = getSupabaseAdmin();
  const { data: manifest, error: manifestError } = await admin.from('regulatory_export_manifests')
    .select('id,company_id,file_type,adapter_version,request_id,sku_id,batch,shipment_id,metadata')
    .eq('id', sourceExportId).eq('company_id', context.companyId).maybeSingle();
  if (manifestError || !manifest || manifest.file_type !== 'trusttags_csv') return NextResponse.json({ success: false, error: 'Select a TrustTags CSV export from this company as the source.' }, { status: 404 });
  if (manifest.shipment_id) {
    const { data: shipment } = await admin.from('shipments').select('plant_id,production_line_id').eq('id', manifest.shipment_id).eq('company_id', context.companyId).maybeSingle();
    if ((access.requiresPlant && !shipment?.plant_id) || (shipment?.plant_id && !await canUsePlant(context, shipment.plant_id))) return NextResponse.json({ success: false, error: 'You do not have access to this shipment plant.' }, { status: 403 });
    if (access.isLineSupervisor && (!shipment?.plant_id || !shipment?.production_line_id || !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, error: 'You can import responses only for an assigned production line.' }, { status: 403 });
  } else if (access.requiresPlant) return NextResponse.json({ success: false, error: 'This response export is not tied to an assigned plant.' }, { status: 403 });
  try {
    const text = await file.text();
    const parsed = parseCsv(text);
    if (parsed.data.length > MAX_ROWS) return NextResponse.json({ success: false, error: 'Response file contains more than 100,000 rows. Split it into smaller files.' }, { status: 413 });
    const sourceResult = await admin.from('regulatory_export_files').select('file_content').eq('company_id', context.companyId).eq('manifest_id', sourceExportId).maybeSingle();
    if (sourceResult.error || !sourceResult.data) throw new Error('Could not read the source export file.');
    const sourceParsed = parseCsv(sourceResult.data.file_content);
    const mapping = { ...TRUSTTAGS_FILE_PROFILE.columns, ...((manifest.metadata as any)?.column_mapping || {}) };
    const sourceHeader = (field: keyof typeof TRUSTTAGS_FILE_PROFILE.columns) => String(mapping[field]).trim().toLowerCase();
    const known = new Set<string>();
    const recordDetails = new Map<string, { packagingLevel: string; sku: string; batch: string; parentSscc: string }>();
    for (const row of sourceParsed.data) {
      const normalizedRow = Object.fromEntries(Object.entries(row).map(([name, value]) => [key(name), value]));
      const id = normalized(normalizedRow[sourceHeader('serial')] || normalizedRow[sourceHeader('sscc')]);
      if (!id) continue;
      const idKey = id.toUpperCase();
      known.add(idKey);
      recordDetails.set(idKey, { packagingLevel: key(normalizedRow[sourceHeader('packagingLevel')]), sku: normalized(normalizedRow[sourceHeader('product')]), batch: normalized(normalizedRow[sourceHeader('batch')]), parentSscc: normalized(normalizedRow[sourceHeader('parentSscc')]) });
    }
    const { data: sourceSku } = manifest.sku_id ? await admin.from('skus').select('sku_code').eq('company_id', context.companyId).eq('id', manifest.sku_id).maybeSingle() : { data: null };
    const expectedVersion = `${manifest.adapter_version}/${String((manifest.metadata as any)?.file_profile_version || TRUSTTAGS_FILE_PROFILE.profileVersion)}`;
    const reconciled = reconcileTrustTagsRows(parsed.data as Array<Record<string, unknown>>, parsed.meta.fields || [], expectedVersion, manifest.request_id, known, { sku: String(sourceSku?.sku_code || ''), batch: String(manifest.batch || ''), records: recordDetails });
    for (const parseError of parsed.errors) {
      const rowIndex = Math.max(0, Number(parseError.row || 0));
      if (reconciled.rows[rowIndex]) {
        reconciled.rows[rowIndex].status = 'rejected';
        reconciled.rows[rowIndex].rejectionCode = 'CSV_PARSE_ERROR';
        reconciled.rows[rowIndex].rejectionMessage = parseError.message;
      }
    }
    const requestId = normalized(form?.get('request_id')) || randomUUID();
    if (!/^[a-zA-Z0-9:_-]{8,120}$/.test(requestId)) return NextResponse.json({ success: false, error: 'Request ID must contain 8 to 120 safe characters.' }, { status: 400 });
    const sourceName = file.name.replace(/[\r\n]/g, '_').slice(0, 200) || 'trusttags-response.csv';
    const { data, error } = await admin.rpc('create_regulatory_import_preview_atomic', {
      p_company_id: context.companyId, p_source_export_id: sourceExportId, p_actor_id: context.userId, p_country_code: 'KE', p_provider_key: 'trusttags-file',
      p_request_id: requestId, p_source_file_name: sourceName, p_checksum: hash(text), p_file_version: expectedVersion,
      p_rows: reconciled.rows.map((row) => ({ row: row.row, recordId: row.recordId, sku: row.sku, batch: row.batch,
        packagingLevel: row.packagingLevel, parentSscc: row.parentSscc, status: row.status, rejectionCode: row.rejectionCode,
        rejectionMessage: row.rejectionMessage, source: row.source })),
      p_metadata: { header_errors: reconciled.headerErrors, parse_errors: parsed.errors.map((entry) => ({ row: entry.row, message: entry.message })) },
    });
    if (error) {
      const duplicate = error.message.includes('DUPLICATE_IMPORT');
      const reused = error.message.includes('REQUEST_ID_REUSED');
      return NextResponse.json({ success: false, error: duplicate ? 'This exact response file was already imported.' : reused ? 'This request ID was used for a different file. Retry with a new request ID.' : 'Could not save response preview.' }, { status: duplicate || reused ? 409 : 500 });
    }
    const result = Array.isArray(data) ? data[0] : data;
    const counts = reconciled.rows.reduce((acc, row) => ({ ...acc, [row.status]: acc[row.status] + 1 }), { accepted: 0, rejected: 0, duplicate: 0, unknown: 0 });
    return NextResponse.json({ success: true, session: result?.session, duplicate: Boolean(result?.duplicate), counts,
      rows: reconciled.rows, headerErrors: reconciled.headerErrors, parseErrors: parsed.errors.map((entry) => ({ row: entry.row, message: entry.message })),
      sourceExportId, sourceFileName: sourceName, checksum: hash(text), requestId });
  } catch (error) {
    console.error('TrustTags reconciliation preview failed', { companyId: context.companyId, userId: context.userId, sourceExportId, error });
    return NextResponse.json({ success: false, error: 'Could not preview the TrustTags response right now.' }, { status: 500 });
  }
}
