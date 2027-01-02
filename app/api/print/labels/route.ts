import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, hasPermission, normalizeEnterpriseRole, phase1Context } from '@/lib/phase1/auth';
import { filterAcceptedUnitLabels, validatePrintSelection, validateGeneratedLabel } from '@/lib/printCenter/selection';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) return NextResponse.json({ error: 'Your role can view information but cannot print labels.' }, { status: 403 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  const canAccessBatch = async (batch: { plant_id?: string | null; production_line_id?: string | null }) => role === 'company_admin' || Boolean(batch.plant_id && batch.production_line_id && await canUseLine(context, batch.plant_id, batch.production_line_id));
  const url = new URL(req.url);
  const importSessionId = url.searchParams.get('import_session_id')?.trim();
  const serial = url.searchParams.get('serial')?.trim();
  const generationBatchId = url.searchParams.get('generation_batch_id')?.trim();
  const skuCode = url.searchParams.get('sku_code')?.trim().toUpperCase();
  const productBatch = url.searchParams.get('batch')?.trim();
  const level = url.searchParams.get('level') || 'unit';
  const requestedQuantity = Number(url.searchParams.get('quantity'));
  if (importSessionId) {
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(importSessionId)) return NextResponse.json({ error: 'A valid ERP import session ID is required' }, { status: 400 });
    const admin = getSupabaseAdmin();
    const { data: session, error: sessionError } = await admin.from('erp_import_sessions').select('id,import_type,status,archived_at').eq('company_id', context.companyId).eq('id', importSessionId).maybeSingle();
    if (sessionError) return NextResponse.json({ error: 'Unable to verify imported label access' }, { status: 500 });
    if (!session || session.import_type !== 'unit' || session.status !== 'completed') return NextResponse.json({ error: 'Completed imported labels were not found in this company' }, { status: 404 });
    const saved: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from('erp_import_session_labels')
        .select('label_unit_id,generation_batch_id,unit_sku_master_id,plant_id,production_line_id,gtin,batch,mfd,expiry,mrp,serial,payload')
        .eq('company_id', context.companyId).eq('import_session_id', importSessionId).order('label_unit_id').range(from, from + 999);
      if (error) return NextResponse.json({ error: 'Unable to load exact imported label references' }, { status: 500 });
      saved.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    if (!saved.length) return NextResponse.json({ error: 'Link this verified legacy import to an authorized plant and line before printing its original labels' }, { status: 409 });
    const generationIds = [...new Set(saved.map((item) => String(item.generation_batch_id)))];
    const batches: any[] = [];
    for (let start = 0; start < generationIds.length; start += 500) {
      const chunk = generationIds.slice(start, start + 500);
      const { data, error } = await admin.from('code_generation_batches').select('id,plant_id,production_line_id,sku_code_snapshot,product_batch_snapshot')
        .eq('company_id', context.companyId).in('id', chunk);
      if (error) return NextResponse.json({ error: 'Unable to verify imported label scope' }, { status: 500 });
      batches.push(...(data || []));
    }
    if (batches.length !== generationIds.length) return NextResponse.json({ error: 'One or more saved label batches are unavailable in this company' }, { status: 404 });
    for (const batch of batches) if (!await canAccessBatch(batch)) return NextResponse.json({ error: 'You do not have access to one or more imported label plant or line scopes' }, { status: 403 });
    const dispositions: any[] = [];
    const unitIds = saved.map((item) => String(item.label_unit_id));
    for (let start = 0; start < unitIds.length; start += 500) {
      const chunk = unitIds.slice(start, start + 500);
      const { data, error } = await admin.from('label_dispositions').select('label_unit_id,disposition,created_at')
        .eq('company_id', context.companyId).in('label_unit_id', chunk).order('created_at', { ascending: false });
      if (error) return NextResponse.json({ error: 'Unable to verify accepted imported labels' }, { status: 500 });
      dispositions.push(...(data || []));
    }
    const printable = filterAcceptedUnitLabels(saved.map((item) => ({ ...item, id: String(item.label_unit_id), serial: String(item.serial), payload: String(item.payload) })), dispositions);
    if (!printable.length) return NextResponse.json({ error: 'No accepted imported labels remain available to print', available_quantity: 0 }, { status: 404 });
    const invalidLabel = printable.find((item) => !validateGeneratedLabel({ level: 'unit', payload: item.payload, serial: item.serial }).ok);
    if (invalidLabel) return NextResponse.json({ error: 'One or more saved imported labels has an invalid GS1 payload and cannot be rendered' }, { status: 400 });
    const masterIds = [...new Set(printable.map((item) => String(item.unit_sku_master_id)))];
    const { data: masters, error: masterError } = await admin.from('unit_sku_master').select('id,sku_code').eq('company_id', context.companyId).in('id', masterIds);
    if (masterError) return NextResponse.json({ error: 'Unable to load imported SKU details' }, { status: 500 });
    const skuByMaster = new Map((masters || []).map((item: any) => [String(item.id), String(item.sku_code)]));
    const generationById = new Map(batches.map((item) => [String(item.id), item]));
    const items = printable.map((item) => ({
      id: String(item.label_unit_id), serial: String(item.serial), payload: String(item.payload), gtin: String(item.gtin), batch: String(item.batch), mfd: item.mfd, expiry: String(item.expiry), mrp: item.mrp,
      generation_batch_id: String(item.generation_batch_id), unit_sku_master_id: String(item.unit_sku_master_id),
      plant_id: item.plant_id, production_line_id: item.production_line_id,
      sku_code: skuByMaster.get(String(item.unit_sku_master_id)) || generationById.get(String(item.generation_batch_id))?.sku_code_snapshot || '',
      code_type: 'DATAMATRIX', packaging_level: 'unit',
    }));
    const uniqueSkus = [...new Set(items.map((item) => item.sku_code))];
    const uniqueBatches = [...new Set(items.map((item) => item.batch))];
    return NextResponse.json({
      items, available_quantity: items.length, quantity: items.length,
      selection: {
        import_session_id: importSessionId, generation_batch_ids: generationIds, packaging_level: 'unit',
        sku_code: uniqueSkus.length === 1 ? uniqueSkus[0] : null, batch: uniqueBatches.length === 1 ? uniqueBatches[0] : null,
        plant_id: items[0]?.plant_id || null, production_line_id: items[0]?.production_line_id || null,
        can_print: hasPermission(context, 'print.execute'),
      },
    });
  }
  if (skuCode || productBatch) {
    if (!skuCode || !productBatch) return NextResponse.json({ error: 'SKU and batch are both required' }, { status: 400 });
    if (!['unit', 'box', 'carton', 'pallet'].includes(level)) return NextResponse.json({ error: 'Invalid packaging level' }, { status: 400 });
    if (!Number.isInteger(requestedQuantity) || requestedQuantity < 1 || requestedQuantity > 100000) return NextResponse.json({ error: 'Quantity must be between 1 and 100000' }, { status: 400 });
    const admin = getSupabaseAdmin();
    const { data: sku } = await admin.from('skus').select('id,sku_code,sku_name').eq('company_id', context.companyId).ilike('sku_code', skuCode).is('deleted_at', null).maybeSingle();
    const { data: masters, error: masterError } = await admin.from('unit_sku_master').select('sku_code,gtin,batch,expiry').eq('company_id', context.companyId).ilike('sku_code', skuCode).ilike('batch', productBatch).is('deleted_at', null);
    if (masterError) return NextResponse.json({ error: 'Unable to verify SKU and batch selection' }, { status: 500 });
    if ((!sku && !masters?.length) || !masters?.length) return NextResponse.json({ error: 'Selected batch does not belong to this SKU' }, { status: 400 });
    const { data: generations, error: generationError } = await admin.from('code_generation_batches')
      .select('id,generation_family,symbol_type,sku_code_snapshot,product_batch_snapshot,plant_id,production_line_id')
      .eq('company_id', context.companyId).ilike('sku_code_snapshot', skuCode).ilike('product_batch_snapshot', productBatch);
    if (generationError) return NextResponse.json({ error: 'Unable to resolve selected print batch' }, { status: 500 });
    const acceptedGenerations = [];
    for (const row of generations || []) if ((level === 'unit' ? row.generation_family === 'UNIT' : row.generation_family === 'SSCC') && await canAccessBatch(row)) acceptedGenerations.push(row);
    const ids = acceptedGenerations.map((row: any) => row.id).filter((id: string) => !generationBatchId || id === generationBatchId);
    if (generationBatchId && !ids.length) return NextResponse.json({ error: 'Generated batch does not match the selected SKU, batch, and packaging level' }, { status: 400 });
    if (!ids.length) return NextResponse.json({ error: `No printable ${level} labels exist for this SKU and batch`, available_quantity: 0 }, { status: 404 });
    const table = level === 'unit' ? 'labels_units' : level === 'box' ? 'boxes' : `${level}s`;
    const columns = level === 'unit' ? 'id,serial,payload,gtin,batch,mfd,expiry,mrp,generation_batch_id' : 'id,sscc,sscc_with_ai,generation_batch_id';
    const allItems: any[] = [];
    for (let start = 0; start < ids.length; start += 500) {
      const chunk = ids.slice(start, start + 500);
      for (let from = 0; ; from += 1000) {
        const { data, error } = await admin.from(table).select(columns).eq('company_id', context.companyId).in('generation_batch_id', chunk).order('id').range(from, from + 999);
        if (error) return NextResponse.json({ error: 'Unable to load selected company print labels' }, { status: 500 });
        allItems.push(...(data || []));
        if (!data || data.length < 1000) break;
        if (allItems.length > 100000) return NextResponse.json({ error: 'Print batch exceeds 100000 labels' }, { status: 413 });
      }
    }
    if (level === 'unit' && allItems.length) {
      const dispositions:any[]=[];
      for(let start=0;start<allItems.length;start+=500){const unitIds=allItems.slice(start,start+500).map((item)=>item.id);const {data,error}=await admin.from('label_dispositions').select('label_unit_id,disposition,created_at').eq('company_id',context.companyId).in('label_unit_id',unitIds).order('created_at',{ascending:false});if(error)return NextResponse.json({error:'Unable to verify accepted unit labels'},{status:500});dispositions.push(...(data||[]));}
      const acceptedItems=filterAcceptedUnitLabels(allItems,dispositions);
      allItems.length=0; for(const item of acceptedItems) allItems.push(item);
    }
    const availableQuantity = allItems.length;
    if (!availableQuantity) return NextResponse.json({ error: `No printable ${level} labels exist for this SKU and batch`, available_quantity: 0 }, { status: 404 });
    const validation = validatePrintSelection({ companyId: context.companyId, skuCode, batch: productBatch, level, quantity: requestedQuantity, batches: [{ companyId: context.companyId, skuCode, batch: productBatch, availableByLevel: { unit: level === 'unit' ? availableQuantity : 0, box: level === 'box' ? availableQuantity : 0, carton: level === 'carton' ? availableQuantity : 0, pallet: level === 'pallet' ? availableQuantity : 0 } }] });
    if (!validation.ok) return NextResponse.json({ error: validation.error, available_quantity: availableQuantity }, { status: 400 });
    let items = allItems.slice(0, requestedQuantity);
    const invalidLabel = items.find((item) => !validateGeneratedLabel({ level, payload: level === 'unit' ? item.payload : item.sscc_with_ai || `(00)${item.sscc}`, serial: level === 'unit' ? item.serial : item.sscc }).ok);
    if (invalidLabel) return NextResponse.json({ error: 'One or more accepted labels has an invalid GS1 payload and cannot be rendered' }, { status: 400 });
    if (level === 'unit') {
      items = items.map((item) => ({ ...item, code_type: 'DATAMATRIX', packaging_level: level }));
    } else {
      const childTable = level === 'box' ? 'labels_units' : level === 'carton' ? 'boxes' : 'cartons';
      const parentColumn = level === 'box' ? 'box_id' : level === 'carton' ? 'carton_id' : 'pallet_id';
      const counts = new Map<string,number>();
      for(let start=0;start<items.length;start+=500){const ids=items.slice(start,start+500).map((item)=>item.id);const {data,error}=await admin.from(childTable).select(parentColumn).eq('company_id',context.companyId).in(parentColumn,ids);if(error)return NextResponse.json({error:'Unable to load packaging quantities'},{status:500});for(const child of data||[]){const parentId=String((child as any)[parentColumn]);counts.set(parentId,(counts.get(parentId)||0)+1);}}
      items = items.map((item) => ({ ...item, serial: item.sscc, payload: item.sscc_with_ai || `(00)${item.sscc}`, gtin: masters?.[0]?.gtin || null, batch: productBatch, expiry: masters?.[0]?.expiry || null, packaging_quantity: counts.get(item.id) || Number(item.meta?.quantity || 0), code_type: 'GS1_128', packaging_level: level }));
    }
    return NextResponse.json({ items, available_quantity: availableQuantity, quantity: items.length, selection: { sku_code: sku?.sku_code || masters?.[0]?.sku_code, sku_name: sku?.sku_name || sku?.sku_code || masters?.[0]?.sku_code, gtin: masters?.[0]?.gtin || null, batch: masters?.[0]?.batch, expiry: masters?.[0]?.expiry, packaging_level: level, generation_batch_ids: ids } });
  }
  if (generationBatchId) {
    if (!['unit', 'box', 'carton', 'pallet'].includes(level)) return NextResponse.json({ error: 'Invalid packaging level' }, { status: 400 });
    const { data: generationBatch, error: generationBatchError } = await getSupabaseAdmin().from('code_generation_batches').select('id,plant_id,production_line_id').eq('company_id', context.companyId).eq('id', generationBatchId).maybeSingle();
    if (generationBatchError) return NextResponse.json({ error: 'Unable to verify print batch access' }, { status: 500 });
    if (!generationBatch) return NextResponse.json({ error: 'Generated batch not found in this company' }, { status: 404 });
    if (!await canAccessBatch(generationBatch)) return NextResponse.json({ error: 'You do not have access to this print batch.' }, { status: 403 });
    const table = level === 'unit' ? 'labels_units' : level === 'box' ? 'boxes' : `${level}s`;
    const columns = level === 'unit' ? 'id,serial,payload,gtin,batch,mfd,expiry,mrp,generation_batch_id' : 'id,sscc,sscc_with_ai,generation_batch_id';
    const items: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await getSupabaseAdmin().from(table).select(columns).eq('company_id', context.companyId).eq('generation_batch_id', generationBatchId).order('id').range(from, from + 999);
      if (error) return NextResponse.json({ error: 'Unable to load company print batch' }, { status: 500 });
      items.push(...(data || []));
      if (!data || data.length < 1000) break;
      if (items.length > 100000) return NextResponse.json({ error: 'Print batch exceeds 100000 labels' }, { status: 413 });
    }
    if (!items.length) return NextResponse.json({ error: 'No labels found for this batch and packaging level' }, { status: 404 });
    let codeType = 'DATAMATRIX';
    if (level === 'unit') {
      codeType = 'DATAMATRIX';
      const dispositions: any[] = [];
      for (let start = 0; start < items.length; start += 500) {
        const ids = items.slice(start, start + 500).map((item) => item.id);
        const { data, error } = await getSupabaseAdmin().from('label_dispositions').select('label_unit_id,disposition,created_at')
          .eq('company_id', context.companyId).in('label_unit_id', ids).order('created_at', { ascending: false });
        if (error) return NextResponse.json({ error: 'Unable to verify accepted unit labels' }, { status: 500 });
        dispositions.push(...(data || []));
      }
      const accepted = filterAcceptedUnitLabels(items, dispositions);
      if (!accepted.length) return NextResponse.json({ error: 'No accepted unit labels remain in this batch', available_quantity: 0 }, { status: 404 });
      return NextResponse.json({ items: accepted.map((item) => ({ ...item, code_type: codeType, packaging_level: level })) });
    }
    return NextResponse.json({ items: items.map((item) => ({ ...item, serial: item.sscc, payload: item.sscc_with_ai || `(00)${item.sscc}`, gtin: null, batch: null, code_type: 'GS1_128', packaging_level: level })) });
  }
  if (!serial) return NextResponse.json({ error: 'serial is required' }, { status: 400 });
  const admin = getSupabaseAdmin();
  if (level !== 'unit') {
    if (!['box','carton','pallet'].includes(level)) return NextResponse.json({ error:'Invalid packaging level' }, { status:400 });
    const table = level === 'box' ? 'boxes' : `${level}s`;
    const { data: record, error: recordError } = await admin.from(table).select('id,sscc,sscc_with_ai,meta,generation_batch_id').eq('company_id',context.companyId).eq('sscc',serial).maybeSingle();
    if (recordError) return NextResponse.json({ error:'Unable to load SSCC label' },{status:500});
    if (!record) return NextResponse.json({ error:'SSCC not found in this company' },{status:404});
    if (record.generation_batch_id) {
      const { data: batch } = await admin.from('code_generation_batches').select('plant_id,production_line_id').eq('company_id', context.companyId).eq('id', record.generation_batch_id).maybeSingle();
      if (!batch || !await canAccessBatch(batch)) return NextResponse.json({ error: 'You do not have access to this label.' }, { status: 403 });
    }
    const {data:generation}=record.generation_batch_id ? await admin.from('code_generation_batches').select('sku_code_snapshot,product_batch_snapshot,gtin_snapshot').eq('company_id',context.companyId).eq('id',record.generation_batch_id).maybeSingle() : {data:null};
    return NextResponse.json({ item:{ id:record.id, serial:record.sscc, payload:record.sscc_with_ai || `(00)${record.sscc}`, sku_code:generation?.sku_code_snapshot || null, gtin:record.meta?.gtin || generation?.gtin_snapshot || null, batch:record.meta?.batch || generation?.product_batch_snapshot || null, expiry:record.meta?.expiry || null, packaging_quantity:Number(record.meta?.quantity || 0), generation_batch_id:record.generation_batch_id, packaging_level:level, code_type:'GS1_128' } });
  }
  const { data: label, error } = await admin.from('labels_units').select('id,serial,payload,gtin,batch,mfd,expiry,mrp,generation_batch_id').eq('company_id', context.companyId).eq('serial', serial).maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to load label' }, { status: 500 });
  if (!label) return NextResponse.json({ error: 'Unit serial not found in this company' }, { status: 404 });
  if (label.generation_batch_id) {
    const { data: batch } = await admin.from('code_generation_batches').select('plant_id,production_line_id').eq('company_id', context.companyId).eq('id', label.generation_batch_id).maybeSingle();
    if (!batch || !await canAccessBatch(batch)) return NextResponse.json({ error: 'You do not have access to this label.' }, { status: 403 });
  }
  let generation: any = null;
  if (label.generation_batch_id) {
    const {data:metadata}=await admin.from('code_generation_batches').select('sku_code_snapshot,product_batch_snapshot').eq('company_id',context.companyId).eq('id',label.generation_batch_id).maybeSingle();
    generation=metadata;
  }
  return NextResponse.json({ item: { ...label, sku_code:generation?.sku_code_snapshot || null, code_type: 'DATAMATRIX' } });
}
