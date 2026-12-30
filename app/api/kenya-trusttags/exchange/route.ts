import { createHash, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, hasPermission } from '@/lib/phase1/auth';
import { canUseLine, canUsePlant } from '@/lib/phase1/auth';
import { KENYA_ADAPTER, TRUSTTAGS_FILE_PROFILE, buildTrustTagsCsv, csvEscape, validateKenyaHierarchy } from '@/lib/regulatory/adapters';
import { loadKenyaExchangeRows, listExchangeOptions, listShipmentBatches } from '@/lib/regulatory/exchange-data';
import { buildKenyaEpcisEvents, reconciliationCsv } from '@/lib/regulatory/epcis';
import { createEpcisDocument, validateEpcisEvents, type EpcisEvent } from '@/lib/epcis/v2';
import { createEpcis12Xml } from '@/lib/epcis/v1_2';
import { validateKenyaBatch, KENYA_DEFAULT_PROFILE, type KenyaProfile } from '@/lib/compliance/kenya';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

export const runtime = 'nodejs';

function hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
function queryFailure(message: string, error: unknown) {
  const failure = new Error(message);
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code)) Object.assign(failure, { databaseErrorCode: code });
  return failure;
}
function databaseErrorCode(error: unknown): string | null {
  const code = (error as { databaseErrorCode?: unknown } | null)?.databaseErrorCode;
  return typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code) ? code : null;
}
function databaseOperation(error: unknown): string | null {
  const operation = (error as { databaseOperation?: unknown } | null)?.databaseOperation;
  return typeof operation === 'string' && /^[a-z0-9_.-]{1,96}$/.test(operation) ? operation : null;
}
function errorCsv(errors: Array<{ row: number; field: string; code: string; message: string }>) {
  return ['row,field,code,message', ...errors.map((item) => [item.row,item.field,item.code,item.message].map(csvEscape).join(','))].join('\r\n');
}
function profileFrom(config: any, enabled: boolean): KenyaProfile {
  return { ...KENYA_DEFAULT_PROFILE, ...(config || {}), active: enabled, fields: { ...KENYA_DEFAULT_PROFILE.fields, ...(config?.fields || {}) }, identifiers: { ...KENYA_DEFAULT_PROFILE.identifiers, ...(config?.identifiers || {}) } };
}
function safeFilePart(value: string) { return value.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60) || 'exchange'; }

async function authorize(req: Request, write = false) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return { response } as const;
  if ((!write && !hasPermission(context, 'export.epcis')) || (write && !hasPermission(context, 'regulatory.export'))) {
    return { response: NextResponse.json({ success: false, error: 'Your role cannot create regulatory exports.' }, { status: 403 }) } as const;
  }
  return { context, admin: getSupabaseAdmin() } as const;
}

export async function GET(req: Request) {
  const auth = await authorize(req);
  if ('response' in auth) return auth.response!;
  const { context, admin } = auth;
  const requestId = randomUUID();
  let failureStage = 'bootstrap';
  try {
    const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
    const { data: configuration, error: configurationError } = await admin.rpc('bootstrap_kenya_trusttags_company', {
      p_company_id: context.companyId,
      p_actor_id: context.userId,
    });
    if (configurationError) throw queryFailure('Could not initialize the company TrustTags file-exchange profile.', configurationError);
    if (!configuration) throw new Error('Could not initialize the company TrustTags file-exchange profile.');
    failureStage = 'exchange_options';
    const params = new URL(req.url).searchParams;
    const selectedPlantId = params.get('plant_id');
    const selectedLineId = params.get('production_line_id');
    if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ success: false, error: 'You do not have access to this plant.' }, { status: 403 });
    if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ success: false, error: 'You do not have access to this production line.' }, { status: 403 });
    let options = await listExchangeOptions(admin, context.companyId, selectedPlantId, selectedLineId);
    let allowedShipmentIds: string[] | null = null;
    if (access.requiresShipment || access.requiresPlant) {
      failureStage = 'shipment_scope';
      const scopedShipments = [];
      for (const shipment of options.shipments as any[]) {
        const plantAllowed = shipment.plant_id ? await canUsePlant(context, String(shipment.plant_id)) : false;
        const lineAllowed = !access.isLineSupervisor || (shipment.plant_id && shipment.production_line_id && await canUseLine(context, String(shipment.plant_id), String(shipment.production_line_id)));
        if (plantAllowed && lineAllowed) scopedShipments.push(shipment);
      }
      if (selectedPlantId) scopedShipments.splice(0, scopedShipments.length, ...scopedShipments.filter((shipment: any) => shipment.plant_id === selectedPlantId && (!selectedLineId || shipment.production_line_id === selectedLineId)));
      allowedShipmentIds = scopedShipments.map((shipment: any) => String(shipment.id));
      const requestedShipmentId = params.get('shipment_id');
      if (requestedShipmentId) {
        const allowed = scopedShipments.some((shipment: any) => String(shipment.id) === requestedShipmentId);
        if (!allowed) return NextResponse.json({ success: false, error: 'Selected shipment is not assigned to your account.' }, { status: 403 });
        const shipmentOptions = await listShipmentBatches(admin, context.companyId, requestedShipmentId);
        options = { ...options, ...shipmentOptions, shipments: scopedShipments };
      } else {
        options = { ...options, skus: [], batches: [], shipments: scopedShipments };
      }
    }
    if (selectedPlantId && !access.requiresShipment && !access.requiresPlant) {
      const scopedShipments = (options.shipments as any[]).filter((shipment: any) => shipment.plant_id === selectedPlantId && (!selectedLineId || shipment.production_line_id === selectedLineId));
      allowedShipmentIds = scopedShipments.map((shipment: any) => String(shipment.id));
      options = { ...options, shipments: scopedShipments };
    }
    failureStage = 'export_history';
    const exportColumns = 'id,country_code,provider_key,file_type,adapter_version,file_name,checksum_sha256,row_count,status,request_id,sku_id,batch,shipment_id,created_by,created_at,download_count,last_downloaded_at,metadata';
    const exportsResult = allowedShipmentIds === null
      ? await admin.from('regulatory_export_manifests').select(exportColumns).eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500)
      : allowedShipmentIds.length
        ? await admin.from('regulatory_export_manifests').select(exportColumns).eq('company_id', context.companyId).in('shipment_id', allowedShipmentIds).order('created_at', { ascending: false }).limit(500)
        : { data: [], error: null };
    if (exportsResult.error) throw queryFailure('Could not load exchange history.', exportsResult.error);
    const exportIds = (exportsResult.data || []).map((item: any) => item.id);
    failureStage = 'import_history';
    const importsResult = allowedShipmentIds === null
      ? await admin.from('regulatory_import_sessions').select('id,source_export_id,country_code,provider_key,request_id,source_file_name,source_checksum_sha256,file_version,status,row_count,accepted_count,rejected_count,duplicate_count,unknown_count,created_by,committed_at,created_at').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(500)
      : exportIds.length
        ? await admin.from('regulatory_import_sessions').select('id,source_export_id,country_code,provider_key,request_id,source_file_name,source_checksum_sha256,file_version,status,row_count,accepted_count,rejected_count,duplicate_count,unknown_count,created_by,committed_at,created_at').eq('company_id', context.companyId).in('source_export_id', exportIds).order('created_at', { ascending: false }).limit(500)
        : { data: [], error: null };
    if (importsResult.error) throw queryFailure('Could not load exchange history.', importsResult.error);
    failureStage = 'export_audit_history';
    const [exportEventsResult, exportDownloadsResult] = exportIds.length ? await Promise.all([
      admin.from('regulatory_export_events').select('id,manifest_id,actor_id,event_type,from_status,to_status,metadata,created_at').eq('company_id', context.companyId).in('manifest_id', exportIds).order('created_at', { ascending: false }),
      admin.from('regulatory_export_downloads').select('id,manifest_id,downloaded_by,downloaded_at').eq('company_id', context.companyId).in('manifest_id', exportIds).order('downloaded_at', { ascending: false }),
    ]) : [{ data: [], error: null }, { data: [], error: null }];
    if (exportEventsResult.error) throw queryFailure('Could not load export audit history.', exportEventsResult.error);
    if (exportDownloadsResult.error) throw queryFailure('Could not load export audit history.', exportDownloadsResult.error);
    return NextResponse.json({ success: true, configuration, adapter: KENYA_ADAPTER, provider: TRUSTTAGS_FILE_PROFILE, ...options,
      exports: exportsResult.data || [], imports: importsResult.data || [], exportEvents: exportEventsResult.data || [], exportDownloads: exportDownloadsResult.data || [],
      permissions: { canExport: access.canCreate, canDownload: access.canDownload, canConfigure: access.canConfigure, requiresShipment: access.requiresShipment, isLineSupervisor: access.isLineSupervisor, canImport: access.canImport } }, { headers: { 'x-request-id': requestId } });
  } catch (error) {
    console.error('kenya_exchange_get_failed', JSON.stringify({
      event: 'kenya_exchange_get_failed',
      request_id: requestId,
      error_code: 'KENYA_EXCHANGE_LOAD_FAILED',
      database_error_code: databaseErrorCode(error),
      database_operation: databaseOperation(error),
      stage: failureStage,
      company_id: context.companyId,
      error_type: error instanceof Error ? error.name : 'UnknownError',
    }));
    return NextResponse.json({
      success: false,
      error: 'Unable to load Kenya / TrustTags exchange.',
      error_code: 'KENYA_EXCHANGE_LOAD_FAILED',
      request_id: requestId,
    }, { status: 500, headers: { 'x-request-id': requestId } });
  }
}

export async function POST(req: Request) {
  const auth = await authorize(req, true);
  if ('response' in auth) return auth.response!;
  const { context, admin } = auth;
  const access = regulatoryExchangeAccess(context.seatRole, context.isOwner);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ success: false, error: 'Invalid exchange request.' }, { status: 400 });
  const action = String(body.action || 'validate');
  if (action === 'save_mapping') {
    if (!hasPermission(context, 'regulatory.manage')) return NextResponse.json({ success: false, error: 'Only Company Admin can change the TrustTags file mapping.' }, { status: 403 });
    const supplied = body.mapping && typeof body.mapping === 'object' ? body.mapping : {};
    const mapping: Record<string, string> = {};
    for (const [field, defaultName] of Object.entries(TRUSTTAGS_FILE_PROFILE.columns)) {
      const value = String(supplied[field] || defaultName).trim();
      if (!/^[A-Za-z][A-Za-z0-9 _-]{0,63}$/.test(value)) return NextResponse.json({ success: false, error: `Invalid CSV header for ${field}.` }, { status: 400 });
      mapping[field] = value;
    }
    if (new Set(Object.values(mapping).map((value) => value.toLowerCase())).size !== Object.values(mapping).length) return NextResponse.json({ success: false, error: 'Each TrustTags CSV column must have a different header.' }, { status: 400 });
    const { data, error } = await admin.from('regulatory_file_profiles').insert({ company_id: context.companyId, country_code: 'KE', provider_key: 'trusttags-file', profile_version: `trusttags-csv-${Date.now()}`, column_mapping: mapping, response_mapping: { versionHeader: 'file_version', statusHeader: 'status' }, created_by: context.userId, updated_by: context.userId }).select('profile_version,column_mapping').single();
    if (error) return NextResponse.json({ success: false, error: 'Could not save TrustTags CSV mapping.' }, { status: 500 });
    return NextResponse.json({ success: true, profile: data });
  }
  if (!['validate', 'generate'].includes(action)) return NextResponse.json({ success: false, error: 'Unsupported exchange action.' }, { status: 400 });
  if (!access.canCreate) return NextResponse.json({ success: false, error: 'Your role can view or download history but cannot generate or import exchange files.' }, { status: 403 });
  const selection = { skuId: String(body.sku_id || ''), batch: String(body.batch || ''), shipmentId: body.shipment_id ? String(body.shipment_id) : null };
  if (!selection.skuId || !selection.batch) return NextResponse.json({ success: false, error: 'Select a SKU and batch before validation.' }, { status: 400 });
  if (access.requiresShipment && !selection.shipmentId) return NextResponse.json({ success: false, error: 'Select a shipment from a plant assigned to your account.' }, { status: 403 });
  try {
    const stored = await admin.from('company_compliance_profiles').select('config,enabled,profile_key').eq('company_id', context.companyId).eq('country_code', 'KE').order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (stored.error) throw new Error('Could not load the company Kenya profile.');
    const adapterProfileResult = await admin.from('regulatory_adapter_profiles').select('id,profile_key,adapter_version,configuration').eq('company_id', context.companyId).eq('country_code', 'KE').order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (adapterProfileResult.error) throw new Error('Could not load the versioned Kenya adapter configuration.');
    const profile = profileFrom(stored.data?.config, stored.data?.enabled !== false);
    const loaded = await loadKenyaExchangeRows(admin, context.companyId, selection, profile.identifiers.productRegistration || '');
    if (loaded.shipment?.plant_id && !await canUsePlant(context, String(loaded.shipment.plant_id))) return NextResponse.json({ success: false, error: 'You do not have access to the shipment plant.' }, { status: 403 });
    if (access.isLineSupervisor && (!loaded.shipment?.plant_id || !loaded.shipment?.production_line_id || !await canUseLine(context, String(loaded.shipment.plant_id), String(loaded.shipment.production_line_id)))) {
      return NextResponse.json({ success: false, error: 'You can export only shipment data from a production line assigned to your account.' }, { status: 403 });
    }
    const validation = validateKenyaHierarchy(loaded.rows, loaded.expectedPalletSsccs, { skuId: selection.skuId, batch: selection.batch });
    const batchErrors = loaded.rows[0] ? validateKenyaBatch(profile, { gtin: loaded.rows[0].gtin, batch: selection.batch, mfd: loaded.rows[0].mfd, expiry: loaded.rows[0].expiry, productRegistration: loaded.rows[0].productRegistration }) : ['No unit records were found.'];
    const errors = [...validation.errors,
      ...loaded.structureErrors.map((message) => ({ row: 0, field: 'hierarchy', code: 'incomplete_hierarchy', message })),
      ...batchErrors.map((message) => ({ row: 0, field: 'batch', code: 'kenya_profile', message }))];
    const resultValidation = { ...validation, errors, valid: errors.length === 0 && loaded.rows.length > 0 };
    if (errors.length || !resultValidation.valid) return NextResponse.json({ success: false, validation: resultValidation, errorCsv: errorCsv(errors), error: 'Fix the listed rows before generating exchange files.' }, { status: 422 });
    if (action === 'validate') return NextResponse.json({ success: true, validation: resultValidation, sku: { id: loaded.sku.id, code: loaded.sku.sku_code, name: loaded.sku.sku_name, gtin: loaded.sku.gtin }, batch: selection.batch, shipment: loaded.shipment, productRegistration: loaded.rows[0]?.productRegistration || '', availableUnits: loaded.rows.length });

    const fileType = String(body.file_type || '');
    if (!['trusttags_csv','epcis_2_jsonld','epcis_1_2_xml','reconciliation_csv'].includes(fileType)) return NextResponse.json({ success: false, error: 'Select a supported exchange file type.' }, { status: 400 });
    const requestId = String(body.request_id || '').trim() || randomUUID();
    if (!/^[a-zA-Z0-9:_-]{8,120}$/.test(requestId)) return NextResponse.json({ success: false, error: 'Request ID must contain 8 to 120 safe characters.' }, { status: 400 });
    const shipmentEvents: EpcisEvent[] = [];
    if (selection.shipmentId) {
      const { data, error } = await admin.from('traceability_events').select('payload').eq('company_id', context.companyId).eq('shipment_id', selection.shipmentId).order('event_time', { ascending: true });
      if (error) throw new Error('Could not load shipment trace events.');
      for (const row of data || []) if ((row as any).payload?.type && (row as any).payload?.eventTime) shipmentEvents.push((row as any).payload as EpcisEvent);
    }
    const events = buildKenyaEpcisEvents({ rows: loaded.rows, companyId: context.companyId, requestId, countryCode: 'KE', profileKey: profile.profileId, plantGln: profile.identifiers.manufacturingSiteGln, shipmentEvents });
    const eventValidation = validateEpcisEvents(events);
    if (!eventValidation.valid) return NextResponse.json({ success: false, error: 'EPCIS event validation failed.', validationErrors: eventValidation.errors }, { status: 422 });
    const createdAt = new Date().toISOString();
    let content: string, contentType: string, extension: string, rowCount: number;
    let columnMapping: Record<string, string> = { ...TRUSTTAGS_FILE_PROFILE.columns };
    if (fileType === 'trusttags_csv') {
      const { data: storedMapping, error: mappingError } = await admin.from('regulatory_file_profiles').select('column_mapping').eq('company_id', context.companyId).eq('country_code', 'KE').eq('provider_key', 'trusttags-file').order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (mappingError) throw new Error('Could not load the company TrustTags CSV mapping.');
      columnMapping = { ...columnMapping, ...((storedMapping?.column_mapping as Record<string, string> | undefined) || {}) };
      content = buildTrustTagsCsv(loaded.rows, { shipmentReference: loaded.shipment?.shipment_number || null, mapping: columnMapping }); contentType = 'text/csv; charset=utf-8'; extension = 'csv'; rowCount = loaded.rows.length + resultValidation.counts.boxes + resultValidation.counts.cartons + resultValidation.counts.pallets;
    }
    else if (fileType === 'epcis_2_jsonld') { content = JSON.stringify(createEpcisDocument(events, createdAt), null, 2); contentType = 'application/ld+json; charset=utf-8'; extension = 'jsonld'; rowCount = events.length; }
    else if (fileType === 'epcis_1_2_xml') { content = createEpcis12Xml(events, createdAt); contentType = 'application/xml; charset=utf-8'; extension = 'xml'; rowCount = events.length; }
    else {
      const { data: priorImports, error: priorError } = await admin.from('regulatory_import_sessions').select('id,source_file_name,request_id').eq('company_id', context.companyId).eq('country_code', 'KE').order('created_at', { ascending: false }).limit(100);
      if (priorError) throw new Error('Could not load reconciliation history.');
      const sessionIds = (priorImports || []).map((session: any) => session.id);
      const { data: priorRows, error: rowsError } = sessionIds.length
        ? await admin.from('regulatory_import_rows').select('session_id,record_identifier,sku,batch,packaging_level,parent_sscc,outcome,rejection_code,rejection_message,imported_at').eq('company_id', context.companyId).in('session_id', sessionIds).eq('sku', loaded.sku.sku_code).eq('batch', selection.batch).order('row_number')
        : { data: [], error: null };
      if (rowsError) throw new Error('Could not load reconciliation rows.');
      const bySession = new Map((priorImports || []).map((session: any) => [String(session.id), session]));
      content = reconciliationCsv((priorRows || []).map((row: any) => { const source = bySession.get(String(row.session_id)) as any; return { ...row, source_file: source?.source_file_name || '', request_id: source?.request_id || '' }; }));
      contentType = 'text/csv; charset=utf-8'; extension = 'reconciliation.csv'; rowCount = priorRows?.length || 0;
    }
    const checksum = hash(content);
    const fileName = `kenya-trusttags-${safeFilePart(loaded.sku.sku_code)}-${safeFilePart(selection.batch)}-${safeFilePart(requestId)}.${extension}`;
    const requestHash = hash(JSON.stringify({ selection, fileType, checksum }));
    const { data, error } = await admin.rpc('create_regulatory_export_atomic', { p_company_id: context.companyId, p_actor_id: context.userId,
      p_country_code: 'KE', p_provider_key: 'trusttags-file', p_file_type: fileType, p_adapter_version: KENYA_ADAPTER.adapterVersion,
      p_file_name: fileName, p_checksum: checksum, p_row_count: rowCount, p_request_id: requestId, p_request_hash: requestHash,
      p_sku_id: selection.skuId, p_batch: selection.batch, p_shipment_id: selection.shipmentId, p_metadata: { unit_count: resultValidation.counts.units, box_count: resultValidation.counts.boxes, carton_count: resultValidation.counts.cartons, pallet_count: resultValidation.counts.pallets, profile_key: adapterProfileResult.data?.profile_key || profile.profileId, adapter_profile_id: adapterProfileResult.data?.id || null, adapter_profile_version: adapterProfileResult.data?.adapter_version || KENYA_ADAPTER.adapterVersion, file_profile_version: TRUSTTAGS_FILE_PROFILE.profileVersion, ...(fileType === 'trusttags_csv' ? { column_mapping: columnMapping } : {}) }, p_content_type: contentType, p_file_content: content });
    if (error) return NextResponse.json({ success: false, error: error.message.includes('REQUEST_ID_REUSED') ? 'This request ID was already used for different export data. Retry with a new request ID.' : 'Could not store the export manifest and file.' }, { status: error.message.includes('REQUEST_ID_REUSED') ? 409 : 500 });
    const result = Array.isArray(data) ? data[0] : data;
    return NextResponse.json({ success: true, manifest: result?.manifest, duplicate: Boolean(result?.duplicate), validation: resultValidation, fileName, fileType, version: KENYA_ADAPTER.adapterVersion, rowCount, checksum, createdAt, downloadUrl: `/api/kenya-trusttags/exports/${result?.manifest?.id}/download`, live_upload: false });
  } catch (error) {
    console.error('Kenya / TrustTags exchange failed', { companyId: context.companyId, userId: context.userId, error });
    return NextResponse.json({ success: false, error: 'Kenya / TrustTags exchange could not be completed right now.' }, { status: 500 });
  }
}
