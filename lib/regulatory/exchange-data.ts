import type { SupabaseClient } from '@supabase/supabase-js';
import type { KenyaUnitRow } from '@/lib/regulatory/adapters';

export type ExchangeSelection = { skuId: string; batch: string; shipmentId?: string | null };

function queryFailure(message: string, error: unknown, databaseOperation: string): Error {
  const failure = new Error(message);
  const code = (error as { code?: unknown } | null)?.code;
  Object.assign(failure, { databaseOperation });
  if (typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code)) {
    Object.assign(failure, { databaseErrorCode: code });
  }
  return failure;
}

async function allRows(makeQuery: (from: number, to: number) => any, maxRows = 100000, databaseOperation = 'exchange_data.all_rows'): Promise<any[]> {
  const result: any[] = [];
  for (let start = 0; start < maxRows; start += 1000) {
    const { data, error } = await makeQuery(start, Math.min(start + 999, maxRows - 1));
    if (error) throw queryFailure('Could not load exchange records for this company.', error, databaseOperation);
    result.push(...(data || []));
    if (!data || data.length < 1000) return result;
  }
  throw new Error('This selection is too large to export in one file. Narrow the SKU, batch, or shipment selection.');
}

async function byIds(admin: SupabaseClient, table: string, columns: string, companyId: string, ids: string[]): Promise<any[]> {
  const result: any[] = [];
  for (let start = 0; start < ids.length; start += 500) {
    const { data, error } = await admin.from(table).select(columns).eq('company_id', companyId).in('id', ids.slice(start, start + 500));
    if (error) throw queryFailure('Could not load packaging hierarchy for this company.', error, `exchange_data.${table}`);
    result.push(...(data || []));
  }
  return result;
}

async function byForeignIds(admin: SupabaseClient, table: string, columns: string, companyId: string, field: string, ids: string[]): Promise<any[]> {
  const result: any[] = [];
  for (let start = 0; start < ids.length; start += 500) {
    const { data, error } = await admin.from(table).select(columns).eq('company_id', companyId).in(field, ids.slice(start, start + 500));
    if (error) throw queryFailure('Could not load packaging hierarchy for this company.', error, `exchange_data.${table}`);
    result.push(...(data || []));
  }
  return result;
}

export async function listExchangeOptions(admin: SupabaseClient, companyId: string, plantId?: string | null, productionLineId?: string | null) {
  let labelQuery = admin.from('labels_units').select('sku_id,gtin,batch,mfd,expiry,plant_id,production_line_id').eq('company_id', companyId).order('created_at', { ascending: false });
  if (plantId) labelQuery = labelQuery.eq('plant_id', plantId);
  if (productionLineId) labelQuery = labelQuery.eq('production_line_id', productionLineId);
  let shipmentQuery = admin.from('shipments').select('id,shipment_number,status,country_code,plant_id,production_line_id,destination_name,created_at').eq('company_id', companyId).order('created_at', { ascending: false }).limit(200);
  if (plantId) shipmentQuery = shipmentQuery.eq('plant_id', plantId);
  if (productionLineId) shipmentQuery = shipmentQuery.eq('production_line_id', productionLineId);
  const [skus, labels, shipments, profiles, mappings, adapterProfiles] = await Promise.all([
    allRows((from, to) => admin.from('skus').select('id,sku_code,sku_name,gtin').eq('company_id', companyId).is('deleted_at', null).order('sku_name').range(from, to), 20000, 'exchange_options.skus'),
    allRows((from, to) => labelQuery.range(from, to), 100000, 'exchange_options.labels_units'),
    shipmentQuery,
    admin.from('company_compliance_profiles').select('enabled,config,profile_key').eq('company_id', companyId).eq('country_code', 'KE').order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('regulatory_file_profiles').select('column_mapping,profile_version').eq('company_id', companyId).eq('country_code', 'KE').eq('provider_key', 'trusttags-file').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    admin.from('regulatory_adapter_profiles').select('id,profile_key,adapter_version,enabled,configuration,updated_at').eq('company_id', companyId).eq('country_code', 'KE').order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (shipments.error) throw queryFailure('Could not load shipment options.', shipments.error, 'exchange_options.shipments');
  if (profiles.error) throw queryFailure('Could not load Kenya regulatory profiles.', profiles.error, 'exchange_options.company_compliance_profiles');
  if (mappings.error) throw queryFailure('Could not load Kenya regulatory profiles.', mappings.error, 'exchange_options.regulatory_file_profiles');
  if (adapterProfiles.error) throw queryFailure('Could not load Kenya regulatory profiles.', adapterProfiles.error, 'exchange_options.regulatory_adapter_profiles');
  const skuById = new Map(skus.map((sku: any) => [String(sku.id), sku]));
  const batches = new Map<string, any>();
  for (const label of labels) {
    const key = `${label.sku_id || ''}|${label.batch || ''}|${label.gtin || ''}|${label.expiry || ''}`;
    const sku = skuById.get(String(label.sku_id)) as any;
    if (!sku) continue;
    const current = batches.get(key) || { skuId: sku.id, skuCode: sku.sku_code, skuName: sku.sku_name, gtin: label.gtin || sku.gtin || '', batch: label.batch, mfd: label.mfd, expiry: label.expiry, availableUnits: 0 };
    current.availableUnits++;
    batches.set(key, current);
  }
  return { skus: skus.map((sku: any) => ({ id: sku.id, code: sku.sku_code, name: sku.sku_name, gtin: sku.gtin })),
    batches: [...batches.values()], shipments: shipments.data || [],
    kenyaProfile: profiles.data ? { enabled: profiles.data.enabled, config: profiles.data.config, profileKey: profiles.data.profile_key } : null,
    adapterProfile: adapterProfiles.data ? adapterProfiles.data : null,
    fileProfile: mappings.data ? { version: mappings.data.profile_version, mapping: mappings.data.column_mapping } : null };
}

export async function listShipmentBatches(admin: SupabaseClient, companyId: string, shipmentId: string) {
  const { data: shipment, error } = await admin.from('shipments').select('id').eq('id', shipmentId).eq('company_id', companyId).maybeSingle();
  if (error || !shipment) throw new Error('Selected shipment was not found in this company.');
  const links = await allRows((from, to) => admin.from('shipment_pallets').select('pallet_id').eq('company_id', companyId).eq('shipment_id', shipmentId).is('released_at', null).range(from, to));
  const palletIds = [...new Set(links.map((row: any) => String(row.pallet_id)))];
  if (!palletIds.length) return { skus: [], batches: [] };
  const cartons = await byForeignIds(admin, 'cartons', 'id,pallet_id', companyId, 'pallet_id', palletIds);
  const cartonIds = [...new Set(cartons.map((row: any) => String(row.id)))];
  const boxesByCarton = cartonIds.length ? await byForeignIds(admin, 'boxes', 'id,carton_id,pallet_id', companyId, 'carton_id', cartonIds) : [];
  const boxesByPallet = await byForeignIds(admin, 'boxes', 'id,carton_id,pallet_id', companyId, 'pallet_id', palletIds);
  const boxIds = [...new Set([...boxesByCarton, ...boxesByPallet].map((row: any) => String(row.id)))];
  if (!boxIds.length) return { skus: [], batches: [] };
  const units = await byForeignIds(admin, 'labels_units', 'sku_id,gtin,batch,mfd,expiry', companyId, 'box_id', boxIds);
  const skuIds = [...new Set(units.map((row: any) => String(row.sku_id || '')).filter(Boolean))];
  const skus = skuIds.length ? await byIds(admin, 'skus', 'id,sku_code,sku_name,gtin', companyId, skuIds) : [];
  const skuById = new Map(skus.map((sku: any) => [String(sku.id), sku]));
  const batches = new Map<string, any>();
  for (const unit of units) {
    const sku = skuById.get(String(unit.sku_id));
    if (!sku) continue;
    const key = `${unit.sku_id}|${unit.batch || ''}|${unit.gtin || ''}|${unit.expiry || ''}`;
    const current = batches.get(key) || { skuId: sku.id, skuCode: sku.sku_code, skuName: sku.sku_name, gtin: unit.gtin || sku.gtin || '', batch: unit.batch, mfd: unit.mfd, expiry: unit.expiry, availableUnits: 0 };
    current.availableUnits++;
    batches.set(key, current);
  }
  return { skus: [...new Map([...batches.values()].map((item: any) => [String(item.skuId), { id: item.skuId, code: item.skuCode, name: item.skuName, gtin: item.gtin }])).values()], batches: [...batches.values()] };
}

export async function loadKenyaExchangeRows(admin: SupabaseClient, companyId: string, selection: ExchangeSelection, registrationDefault = '') {
  const skuResult = await admin.from('skus').select('id,sku_code,sku_name,gtin').eq('company_id', companyId).eq('id', selection.skuId).is('deleted_at', null).maybeSingle();
  if (skuResult.error || !skuResult.data) throw new Error('Selected SKU does not belong to this company.');
  const sku = skuResult.data;
  let shipment: any = null;
  let palletIds: string[] = [];
  if (selection.shipmentId) {
    const ship = await admin.from('shipments').select('id,shipment_number,status,country_code,profile_key,plant_id,production_line_id,destination_name,destination_gln').eq('company_id', companyId).eq('id', selection.shipmentId).maybeSingle();
    if (ship.error || !ship.data) throw new Error('Selected shipment was not found in this company.');
    shipment = ship.data;
    const links = await allRows((from, to) => admin.from('shipment_pallets').select('pallet_id').eq('company_id', companyId).eq('shipment_id', selection.shipmentId!).is('released_at', null).range(from, to));
    palletIds = [...new Set(links.map((row: any) => String(row.pallet_id)))];
    if (!palletIds.length) throw new Error('This shipment has no active pallets. Add complete pallets before export.');
  }
  const unitColumns = 'id,sku_id,gtin,batch,mfd,expiry,serial,box_id,generation_batch_id,created_at';
  let units: any[] = [];
  let initialUnits: any[] = [];
  if (!palletIds.length) {
    initialUnits = await allRows((from, to) => admin.from('labels_units').select(unitColumns).eq('company_id', companyId).eq('sku_id', selection.skuId).eq('batch', selection.batch).order('created_at').range(from, to));
    const initialBoxIds = [...new Set(initialUnits.map((row) => row.box_id).filter(Boolean).map(String))];
    const initialBoxes = await byIds(admin, 'boxes', 'id,carton_id,pallet_id,sscc,sku_id,unit_sku_master_id', companyId, initialBoxIds);
    const initialCartonIds = [...new Set(initialBoxes.map((row) => row.carton_id).filter(Boolean).map(String))];
    const initialCartons = await byIds(admin, 'cartons', 'id,pallet_id,sscc,sku_id,unit_sku_master_id', companyId, initialCartonIds);
    palletIds = [...new Set([...initialCartons.map((row) => row.pallet_id), ...initialBoxes.map((row) => row.pallet_id)].filter(Boolean).map(String))];
  }
  let pallets = await byIds(admin, 'pallets', 'id,sscc,sku_id,unit_sku_master_id', companyId, palletIds);
  let cartons = await byForeignIds(admin, 'cartons', 'id,pallet_id,sscc,sku_id,unit_sku_master_id', companyId, 'pallet_id', palletIds);
  const cartonIds = [...new Set(cartons.map((row) => String(row.id)))];
  const boxesByCarton = await byForeignIds(admin, 'boxes', 'id,carton_id,pallet_id,sscc,sku_id,unit_sku_master_id', companyId, 'carton_id', cartonIds);
  const boxesByPallet = await byForeignIds(admin, 'boxes', 'id,carton_id,pallet_id,sscc,sku_id,unit_sku_master_id', companyId, 'pallet_id', palletIds);
  const boxesMap = new Map([...boxesByCarton, ...boxesByPallet].map((row: any) => [String(row.id), row]));
  let boxes = [...boxesMap.values()];
  const boxIds = [...new Set(boxes.map((row) => String(row.id)))];
  if (boxIds.length) units = await byForeignIds(admin, 'labels_units', unitColumns, companyId, 'box_id', boxIds);
  const unitsById = new Map([...initialUnits, ...units].map((row: any) => [String(row.id), row]));
  units = [...unitsById.values()];
  const structureErrors: string[] = [];
  for (const pallet of pallets) if (!cartons.some((carton) => String(carton.pallet_id) === String(pallet.id))) structureErrors.push(`Pallet ${pallet.sscc || pallet.id} has no carton records.`);
  for (const carton of cartons) if (!boxes.some((box) => String(box.carton_id) === String(carton.id))) structureErrors.push(`Carton ${carton.sscc || carton.id} has no box records.`);
  for (const box of boxes) if (!units.some((unit) => String(unit.box_id) === String(box.id))) structureErrors.push(`Box ${box.sscc || box.id} has no serialized unit records.`);
  if (selection.shipmentId) {
    const cartonById = new Map(cartons.map((row: any) => [String(row.id), row]));
    const selectedPalletIds = new Set<string>();
    const resolvePalletId = (unit: any) => {
      const box = boxesMap.get(String(unit.box_id));
      const carton = box?.carton_id ? cartonById.get(String(box.carton_id)) : null;
      return carton?.pallet_id ? String(carton.pallet_id) : box?.pallet_id ? String(box.pallet_id) : null;
    };
    for (const unit of units) if (String(unit.sku_id || '') === selection.skuId && String(unit.batch || '') === selection.batch) {
      const palletId = resolvePalletId(unit); if (palletId) selectedPalletIds.add(palletId);
    }
    if (selectedPalletIds.size) {
      units = units.filter((unit) => { const palletId = resolvePalletId(unit); return Boolean(palletId && selectedPalletIds.has(palletId)); });
      pallets = pallets.filter((row: any) => selectedPalletIds.has(String(row.id)));
      cartons = cartons.filter((row: any) => selectedPalletIds.has(String(row.pallet_id)));
      boxes = boxes.filter((row: any) => selectedPalletIds.has(String(row.pallet_id)) || Boolean(row.carton_id && cartons.some((carton: any) => String(carton.id) === String(row.carton_id))));
      palletIds = [...selectedPalletIds];
    } else {
      units = []; pallets = []; cartons = []; boxes = []; palletIds = [];
    }
  }
  if (!units.length && !selection.shipmentId) throw new Error('No serialized units match this SKU and batch.');
  if (!palletIds.length) palletIds = [...new Set(boxes.map((row) => row.pallet_id).filter(Boolean).map(String))];
  const boxById = new Map(boxes.map((row) => [String(row.id), row]));
  const cartonById = new Map(cartons.map((row) => [String(row.id), row]));
  const palletById = new Map(pallets.map((row) => [String(row.id), row]));
  const generationIds = [...new Set(units.map((row) => row.generation_batch_id).filter(Boolean).map(String))];
  const generationById = new Map<string, any>();
  for (let start = 0; start < generationIds.length; start += 500) {
    const { data, error } = await admin.from('code_generation_batches').select('id,meta').eq('company_id', companyId).in('id', generationIds.slice(start, start + 500));
    if (error) throw new Error('Could not load product registration data.');
    for (const row of data || []) generationById.set(String((row as any).id), row);
  }
  const rows: KenyaUnitRow[] = units.map((unit, index) => {
    const box = boxById.get(String(unit.box_id));
    const cartonId = box?.carton_id ? String(box.carton_id) : null;
    const carton = cartonId ? cartonById.get(cartonId) : null;
    const palletId = carton?.pallet_id ? String(carton.pallet_id) : box?.pallet_id ? String(box.pallet_id) : null;
    const pallet = palletId ? palletById.get(palletId) : null;
    const generation = generationById.get(String(unit.generation_batch_id));
    return { row: index + 2, skuId: unit.sku_id || null, skuCode: String(sku.sku_code || ''), skuName: String(sku.sku_name || ''),
      gtin: String(unit.gtin || sku.gtin || ''), batch: String(unit.batch || ''), mfd: String(unit.mfd || ''), expiry: String(unit.expiry || ''),
      productRegistration: String(generation?.meta?.product_registration || registrationDefault || ''), serial: String(unit.serial || ''),
      boxId: box?.id ? String(box.id) : null, cartonId: carton?.id ? String(carton.id) : null, palletId: pallet?.id ? String(pallet.id) : null,
      boxSscc: String(box?.sscc || ''), cartonSscc: String(carton?.sscc || ''), palletSscc: String(pallet?.sscc || '') };
  });
  const expectedPalletSsccs = pallets.filter((row) => palletIds.includes(String(row.id))).map((row) => String(row.sscc || '')).filter(Boolean);
  return { sku, shipment, rows, expectedPalletSsccs, structureErrors };
}
