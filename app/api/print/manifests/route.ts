import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, canUseLine, hasPermission, getCurrentUserRole, canAccessGenerationBatch } from '@/lib/phase1/auth';
import { createPrintManifestSelection } from '@/lib/printCenter/selection';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';
import { shipmentDocumentRequestMatches } from '@/lib/traceability/shipment-documents';
import { validateImportedManifestSelection } from '@/lib/printCenter/importManifest';

export const runtime = 'nodejs';

async function createShipmentDocumentManifest(body: any, request: Request, context: NonNullable<Awaited<ReturnType<typeof phase1Context>>['context']>) {
  if (!hasPermission(context, 'print.execute')) return NextResponse.json({ error: 'Your role cannot create print jobs.' }, { status: 403 });
  const shipmentId = String(body?.shipment_id || '');
  const documentKind = String(body?.document_kind || '');
  const version = Number(body?.shipment_document_version);
  const format = String(body?.format || '').toLowerCase();
  const itemCount = Number(body?.item_count);
  const requestId = String(body?.request_id || request.headers.get('idempotency-key') || '').trim();
  const checksum = body?.checksum_sha256 == null ? null : String(body.checksum_sha256);
  const reprintReason = body?.reprint_reason == null ? null : String(body.reprint_reason).trim().slice(0, 500);
  const status = ['downloaded', 'reprinted'].includes(String(body?.status)) ? String(body.status) : 'generated';
  const references: string[] = Array.isArray(body?.label_references) ? body.label_references.map((value: unknown) => String(value)) : [];
  const identifiers: string[] = Array.isArray(body?.identifier_references) ? body.identifier_references.map((value: unknown) => String(value)) : [];
  if (!shipmentId || !['shipment_manifest', 'pallet_shipping_labels'].includes(documentKind) || !Number.isInteger(version) || version < 1 || !['pdf','csv','png','jpg','zpl','epl','txt'].includes(format) || !Number.isInteger(itemCount) || itemCount < 1 || itemCount > 100000 || !requestId || requestId.length > 120 || (checksum && !/^[a-f0-9]{64}$/i.test(checksum)) || (status === 'reprinted' && !reprintReason)) return NextResponse.json({ error: 'Shipment, document type, version, format and a reprint reason are required when reprinting.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: shipment, error: shipmentError } = await admin.from('shipments').select('id,plant_id,production_line_id,content_snapshot_version,content_snapshot').eq('company_id', context.companyId).eq('id', shipmentId).maybeSingle();
  if (shipmentError) return NextResponse.json({ error: 'Unable to verify shipment document access.' }, { status: 500 });
  if (!shipment || !shipment.content_snapshot) return NextResponse.json({ error: 'Shipment document snapshot is unavailable.' }, { status: 404 });
  const role = getCurrentUserRole(context);
  if (!shipment.plant_id || !await canUsePlant(context, shipment.plant_id) || (role === 'line_supervisor' && !shipment.production_line_id) || (shipment.production_line_id && !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ error: 'You do not have access to this shipment.' }, { status: 403 });
  if (version !== Number(shipment.content_snapshot_version || 1)) return NextResponse.json({ error: 'Shipment document version is no longer current.' }, { status: 409 });
  const snapshot = shipment.content_snapshot as any;
  const allowedPallets = new Map((snapshot.pallets || []).map((pallet: any) => [String(pallet.id), String(pallet.sscc)]));
  if (documentKind === 'pallet_shipping_labels' && (!references.length || references.some((id) => !allowedPallets.has(id)) || identifiers.length !== references.length || references.some((id, index) => allowedPallets.get(id) !== identifiers[index]))) return NextResponse.json({ error: 'Label references must match original pallet IDs and SSCCs in this shipment snapshot.' }, { status: 400 });
  if (documentKind === 'shipment_manifest' && (references.length || identifiers.length)) return NextResponse.json({ error: 'Shipment manifest rows do not accept label identifier references.' }, { status: 400 });
  const printerProfileId = body?.printer_profile_id ? String(body.printer_profile_id) : null;
  let printer: any = null;
  if (printerProfileId) {
    const { data, error } = await admin.from('print_printer_profiles').select('id,printer_name,model,plant_id,production_line_id,is_active').eq('company_id', context.companyId).eq('id', printerProfileId).maybeSingle();
    if (error) return NextResponse.json({ error: 'Unable to verify printer profile.' }, { status: 500 });
    if (!data?.is_active || (data.plant_id && data.plant_id !== shipment.plant_id) || (data.production_line_id && data.production_line_id !== shipment.production_line_id)) return NextResponse.json({ error: 'Printer profile is unavailable for this shipment.' }, { status: 404 });
    printer = data;
  }
  const { data: existing, error: existingError } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (existingError) return NextResponse.json({ error: 'Unable to check shipment print request history.' }, { status: 500 });
  if (existing) {
    const matches = shipmentDocumentRequestMatches(existing, { shipmentId, documentKind, version, format, itemCount, checksum, reprintReason, labelReferences: references, identifierReferences: identifiers });
    if (!matches) return NextResponse.json({ error: 'Request ID was reused with different shipment document details.' }, { status: 409 });
    return NextResponse.json({ item: existing, duplicate: true });
  }
  const { data, error } = await admin.from('print_manifests').insert({
    company_id: context.companyId, plant_id: shipment.plant_id, production_line_id: shipment.production_line_id,
    shipment_id: shipmentId, document_kind: documentKind, shipment_document_version: version,
    request_id: requestId, template_key: `${documentKind}-v${version}`, format, item_count: itemCount,
    checksum_sha256: checksum, status, exported_at: new Date().toISOString(), requested_by: context.userId,
    printer_profile_id: printerProfileId, printer_name: printer?.printer_name || (body?.printer_name ? String(body.printer_name).slice(0, 120) : null),
    printer_model: printer?.model || (body?.printer_model ? String(body.printer_model).slice(0, 120) : null),
    label_references: references, identifier_references: identifiers, reprint_reason: reprintReason,
    device_label: body?.device_label ? String(body.device_label).slice(0, 120) : null,
  }).select('*').single();
  if (error) {
    if (error.code === '23505') {
      const { data: replay } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
      if (replay && replay.shipment_id === shipmentId && replay.document_kind === documentKind && Number(replay.shipment_document_version) === version && replay.format === format && replay.item_count === itemCount && replay.checksum_sha256 === checksum) return NextResponse.json({ item: replay, duplicate: true });
      return NextResponse.json({ error: 'Request ID was concurrently used for another print operation.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Unable to create shipment print manifest.' }, { status: 500 });
  }
  return NextResponse.json({ item: data }, { status: 201 });
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) return NextResponse.json({ error: 'Your role cannot view print history.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const params = new URL(req.url).searchParams;
  const selectedPlantId = params.get('plant_id');
  const selectedLineId = params.get('production_line_id');
  const selectedShipmentId = params.get('shipment_id');
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ error: 'You do not have access to this plant.' }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  let query = admin.from('print_manifests').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (selectedPlantId) query = query.eq('plant_id', selectedPlantId);
  if (selectedLineId) query = query.eq('production_line_id', selectedLineId);
  if (selectedShipmentId) query = query.eq('shipment_id', selectedShipmentId);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Unable to load print manifests' }, { status: 500 });
  const visible: any[] = [];
  const role = getCurrentUserRole(context);
  for (const item of data || []) if (await canUsePlant(context, item.plant_id) && (role !== 'line_supervisor' || Boolean(item.production_line_id)) && (!item.production_line_id || await canUseLine(context, item.plant_id, item.production_line_id))) visible.push(item);
  const ids = visible.map((item) => item.id);
  const { data: events, error: eventError } = ids.length ? await admin.from('print_manifest_events').select('*').eq('company_id', context.companyId).in('manifest_id', ids).order('event_time', { ascending: true }) : { data: [], error: null };
  if (eventError) return NextResponse.json({ error: 'Unable to load print audit history' }, { status: 500 });
  const byManifest = new Map<string, any[]>();
  for (const event of events || []) byManifest.set(event.manifest_id, [...(byManifest.get(event.manifest_id) || []), event]);
  return NextResponse.json({ items: visible.map((item) => ({ ...item, events: byManifest.get(item.id) || [] })) });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute')) return NextResponse.json({ error: 'Your role cannot create print jobs.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  if (body?.shipment_id) return createShipmentDocumentManifest(body, req, context);
  const format = String(body?.format || '').toLowerCase();
  const itemCount = Number(body?.item_count);
  const requestId = String(body?.request_id || '').trim();
  const requestedPlantId = body?.plant_id ? String(body.plant_id) : null;
  const requestedLineId = body?.production_line_id ? String(body.production_line_id) : null;
  const resolvedScope = await resolveOperationalContext(req, { plantId: requestedPlantId, lineId: requestedLineId, requirePlant: true, requireLine: true });
  if (!resolvedScope.operationalContext) return resolvedScope.response!;
  const plantId = resolvedScope.operationalContext.plantId;
  const productionLineId = resolvedScope.operationalContext.lineId;
  const role = getCurrentUserRole(context);
  const templateKey = String(body?.template_key || 'standard-unit').trim().slice(0, 80);
  const checksum = body?.checksum_sha256 == null ? null : String(body.checksum_sha256);
  const reprintReason = body?.reprint_reason == null ? null : String(body.reprint_reason).trim().slice(0, 500);
  const skuCode = body?.sku_code ? String(body.sku_code).trim().toUpperCase() : null;
  const productBatch = body?.product_batch ? String(body.product_batch).trim() : null;
  const packagingLevel = body?.packaging_level ? String(body.packaging_level).trim().toLowerCase() : null;
  const importSessionId = body?.import_session_id ? String(body.import_session_id).trim() : null;
  if (importSessionId && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(importSessionId)) return NextResponse.json({ error: 'A valid ERP import session ID is required.' }, { status: 400 });
  const generationBatchIds: string[] = Array.isArray(body?.generation_batch_ids) ? [...new Set<string>((body.generation_batch_ids as unknown[]).map((value) => String(value)))] : [];
  if (!['pdf','png','jpg','zpl','epl','csv','txt'].includes(format) || !Number.isInteger(itemCount) || itemCount < 1 || itemCount > 100000 || !requestId || requestId.length > 120 || (checksum && !/^[a-f0-9]{64}$/i.test(checksum))) {
    return NextResponse.json({ error: 'A supported format and valid item_count are required' }, { status: 400 });
  }
  if (body?.status === 'reprinted' && !reprintReason) return NextResponse.json({ error: 'A reason is required when reprinting labels.' }, { status: 400 });
  if (importSessionId) {
    if (packagingLevel !== 'unit' || !generationBatchIds.length) return NextResponse.json({ error: 'Imported label manifests require unit labels and their exact generation batches.' }, { status: 400 });
  } else if ((skuCode || productBatch || packagingLevel || generationBatchIds.length) && (!skuCode || !productBatch || !['unit','box','carton','pallet'].includes(packagingLevel || '') || !generationBatchIds.length)) return NextResponse.json({ error: 'SKU, batch, packaging level and resolved generation batches are required together' }, { status: 400 });
  if (!plantId || !productionLineId) return NextResponse.json({ error: 'Select a plant and production line before creating a print job.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  let selectedLine: { id: string; name: string } | null = null;
  if (productionLineId) {
    if (!plantId) return NextResponse.json({ error: 'Select a plant for the production line' }, { status: 400 });
    const { data: line, error: lineError } = await admin.from('plant_production_lines').select('id,name').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', productionLineId).eq('is_active', true).maybeSingle();
    if (lineError) return NextResponse.json({ error: 'Unable to verify production line' }, { status: 500 });
    if (!line) return NextResponse.json({ error: 'Production line does not belong to the selected plant' }, { status: 400 });
    if (!await canUseLine(context, plantId, productionLineId)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
    selectedLine = line;
  }
  const batchId = body?.generation_batch_id ? String(body.generation_batch_id) : null;
  const resolvedBatchIds: string[] = generationBatchIds.length ? generationBatchIds : batchId ? [batchId] : [];
  let exactImportReferences: string[] = [];
  let exactImportBatchIds: string[] = [];
  if (importSessionId) {
    const { data: session, error: sessionError } = await admin.from('erp_import_sessions').select('id,import_type,status').eq('company_id', context.companyId).eq('id', importSessionId).maybeSingle();
    if (sessionError) return NextResponse.json({ error: 'Unable to verify imported label manifest access.' }, { status: 500 });
    if (!session || session.import_type !== 'unit' || session.status !== 'completed') return NextResponse.json({ error: 'Completed imported labels were not found in this company.' }, { status: 404 });
    const { data: acceptedLabels, error: acceptedError } = await admin.from('erp_import_session_labels').select('label_unit_id,generation_batch_id')
      .eq('company_id', context.companyId).eq('import_session_id', importSessionId);
    if (acceptedError) return NextResponse.json({ error: 'Unable to verify exact imported label references.' }, { status: 500 });
    exactImportReferences = (acceptedLabels || []).map((item: any) => String(item.label_unit_id));
    exactImportBatchIds = [...new Set((acceptedLabels || []).map((item: any) => String(item.generation_batch_id)))];
    if (!exactImportReferences.length || exactImportReferences.length !== itemCount || exactImportBatchIds.length !== resolvedBatchIds.length || exactImportBatchIds.some((id) => !resolvedBatchIds.includes(id))) {
      return NextResponse.json({ error: 'Imported manifest selection must match every exact saved label from this import.' }, { status: 400 });
    }
  }
  if (resolvedBatchIds.length) {
    let batchQuery = admin.from('code_generation_batches').select('id,plant_id,production_line_id,batch_kind,import_session_id,sku_code_snapshot,product_batch_snapshot,generation_family').eq('company_id', context.companyId).in('id', resolvedBatchIds);
    if (skuCode) batchQuery = batchQuery.ilike('sku_code_snapshot', skuCode).ilike('product_batch_snapshot', productBatch!);
    const { data: batches, error: batchError } = await batchQuery;
    if (batchError) return NextResponse.json({ error: 'Unable to verify generation batch ownership' }, { status: 500 });
    if ((batches || []).length !== resolvedBatchIds.length) return NextResponse.json({ error: 'Generation batch does not match the selected company, SKU and batch' }, { status: 404 });
    for (const batch of batches || []) if (!await canAccessGenerationBatch(context, batch)) return NextResponse.json({ error: 'You do not have access to one or more selected generation batches.' }, { status: 403 });
    if ((batches || []).some((batch: any) => batch.batch_kind === 'imported' && (!batch.import_session_id || batch.plant_id !== plantId || batch.production_line_id !== productionLineId))) return NextResponse.json({ error: 'Imported label print scope must match its verified import batch plant and production line.' }, { status: 403 });
    if (packagingLevel && (batches || []).some((batch: any) => (packagingLevel === 'unit' ? batch.generation_family !== 'UNIT' : batch.generation_family !== 'SSCC'))) return NextResponse.json({ error: 'Generation batch packaging level does not match the selection' }, { status: 400 });
  }
  const references: string[] = Array.isArray(body?.label_references) ? body.label_references.map((value:unknown)=>String(value)) : [];
  const identifiers: string[] = Array.isArray(body?.identifier_references) ? body.identifier_references.map((value:unknown)=>String(value)) : [];
  if (identifiers.length && (identifiers.length !== itemCount || identifiers.some((value)=>!value || value.length>120))) return NextResponse.json({ error:'Identifier references must match the print quantity' }, { status:400 });
  if (importSessionId && !validateImportedManifestSelection({ acceptedReferences: exactImportReferences, acceptedGenerationBatchIds: exactImportBatchIds, requestedReferences: references, requestedGenerationBatchIds: resolvedBatchIds, itemCount }).ok) return NextResponse.json({ error: 'Imported manifest references must include every exact accepted label from this session.' }, { status: 400 });
  if (references.length) {
    if (!packagingLevel || !resolvedBatchIds.length || references.length !== itemCount || new Set(references).size !== references.length) return NextResponse.json({ error: 'Label references must match the selected quantity and packaging level' }, { status: 400 });
    const table = packagingLevel === 'unit' ? 'labels_units' : packagingLevel === 'box' ? 'boxes' : packagingLevel === 'carton' ? 'cartons' : 'pallets';
    let owned = 0;
    for (let start=0;start<references.length;start+=500) {
      const chunk=references.slice(start,start+500);
      const {data,error:referenceError} = await admin.from(table).select(packagingLevel==='unit'?'id,serial':'id,sscc').eq('company_id',context.companyId).in('generation_batch_id',resolvedBatchIds).in('id',chunk);
      if (referenceError) return NextResponse.json({ error:'Unable to verify label references' }, { status:500 });
      owned += (data || []).length;
      if (identifiers.length) {
        const byId=new Map((data || []).map((item:any)=>[String(item.id),String(item.serial || item.sscc)]));
        if (chunk.some((id,index)=>byId.get(id)!==identifiers[start+index])) return NextResponse.json({ error:'Identifier references do not match the existing labels' }, { status:400 });
      }
    }
    if (owned !== references.length) return NextResponse.json({ error:'One or more labels do not belong to this company, batch or packaging level' }, { status:400 });
  }
  const printerProfileId = body?.printer_profile_id ? String(body.printer_profile_id) : null;
  if (printerProfileId) {
    const { data: printer, error: printerError } = await admin.from('print_printer_profiles').select('id,plant_id,production_line_id').eq('company_id', context.companyId).eq('id', printerProfileId).eq('is_active', true).maybeSingle();
    if (printerError) return NextResponse.json({ error: 'Unable to verify printer profile' }, { status: 500 });
    if (!printer) return NextResponse.json({ error: 'Printer profile is unavailable in this company' }, { status: 404 });
    if (plantId && printer.plant_id && printer.plant_id !== plantId) return NextResponse.json({ error: 'Printer does not belong to the selected plant' }, { status: 400 });
    if (productionLineId && printer.production_line_id && printer.production_line_id !== productionLineId) return NextResponse.json({ error: 'Printer does not belong to the selected line' }, { status: 400 });
  }
  const manifestBatchId = resolvedBatchIds.length === 1 ? resolvedBatchIds[0] : null;
  const { data: selectedSku } = skuCode ? await admin.from('skus').select('sku_name').eq('company_id',context.companyId).ilike('sku_code',skuCode).is('deleted_at',null).maybeSingle() : { data:null };
  const selectionMetadata = skuCode && productBatch && packagingLevel
    ? createPrintManifestSelection({ skuCode, batch: productBatch, level: packagingLevel as 'unit' | 'box' | 'carton' | 'pallet', quantity: itemCount, generationBatchIds: resolvedBatchIds })
    : null;
  const { data: existing, error: existingError } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
  if (existingError) return NextResponse.json({ error: 'Unable to check print request history' }, { status: 500 });
  if (existing) {
    if (existing.format !== format || existing.item_count !== itemCount || existing.generation_batch_id !== manifestBatchId || existing.import_session_id !== importSessionId || existing.template_key !== templateKey || existing.checksum_sha256 !== checksum || (existing.reprint_reason || null) !== reprintReason || (existing.sku_code_snapshot || null) !== skuCode || (existing.product_batch_snapshot || null) !== productBatch || (existing.packaging_level || null) !== packagingLevel) return NextResponse.json({ error: 'Request ID was reused with different print details' }, { status: 409 });
    return NextResponse.json({ item: existing, duplicate: true });
  }
  const { data, error } = await admin.from('print_manifests').insert({
    company_id: context.companyId, plant_id: plantId, generation_batch_id: manifestBatchId, import_session_id: importSessionId,
    sku_name_snapshot: selectedSku?.sku_name || null, sku_code_snapshot: selectionMetadata?.sku_code_snapshot || null, product_batch_snapshot: selectionMetadata?.product_batch_snapshot || null, packaging_level: selectionMetadata?.packaging_level || packagingLevel || null, generation_batch_ids: selectionMetadata?.generation_batch_ids.length ? selectionMetadata.generation_batch_ids : resolvedBatchIds.length ? resolvedBatchIds : null,
    request_id: requestId, template_key: templateKey, format, item_count: itemCount, checksum_sha256: checksum,
    status: body?.status === 'reprinted' ? 'reprinted' : 'generated', exported_at: new Date().toISOString(),
    reprint_reason: reprintReason,
    printer_name: body?.printer_name ? String(body.printer_name).slice(0, 120) : null,
    printer_model: body?.printer_model ? String(body.printer_model).slice(0, 120) : null,
    gtin_snapshot: body?.gtin ? String(body.gtin).slice(0, 32) : null,
    expiry_snapshot: body?.expiry ? String(body.expiry) : null,
    label_references: references,
    identifier_references: identifiers,
    printer_profile_id: printerProfileId,
    production_line: selectedLine?.name || (body?.production_line ? String(body.production_line).slice(0, 120) : null),
    production_line_id: productionLineId,
    device_label: body?.device_label ? String(body.device_label).slice(0, 120) : null,
    requested_by: context.userId,
  }).select('*').single();
  if (error) {
    if (error.code === '23505') {
      const { data: replay } = await admin.from('print_manifests').select('*').eq('company_id', context.companyId).eq('request_id', requestId).maybeSingle();
      if (replay && replay.format === format && replay.item_count === itemCount && replay.checksum_sha256 === checksum && replay.import_session_id === importSessionId && (replay.sku_code_snapshot || null) === skuCode && (replay.product_batch_snapshot || null) === productBatch && (replay.packaging_level || null) === packagingLevel) return NextResponse.json({ item: replay, duplicate: true });
      return NextResponse.json({ error: 'Request ID was concurrently used for another print operation' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Unable to create print manifest' }, { status: 500 });
  }
  return NextResponse.json({ item: data }, { status: 201 });
}
