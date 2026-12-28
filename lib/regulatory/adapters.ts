import { validateGTIN } from '@/lib/gs1/gtin';
import { buildSsccElementString } from '@/lib/gs1/universal';

export type AdapterFieldError = { row: number; field: string; message: string; code: string };
export type KenyaUnitRow = {
  row: number; skuId: string | null; skuCode: string; skuName: string; gtin: string;
  batch: string; mfd: string; expiry: string; productRegistration: string;
  serial: string; boxId: string | null; cartonId: string | null; palletId: string | null;
  boxSscc: string; cartonSscc: string; palletSscc: string;
};
export type KenyaValidation = {
  valid: boolean; errors: AdapterFieldError[]; duplicates: number;
  counts: { units: number; boxes: number; cartons: number; pallets: number };
};

export const KENYA_ADAPTER = {
  countryCode: 'KE', countryName: 'Kenya', profileKey: 'kenya-configurable-v1', adapterVersion: 'ke-1.0.0',
  requiredProductFields: ['gtin', 'product_registration_id', 'batch', 'manufacturing_date', 'expiry_date'] as const,
  epcisVersions: ['2.0', '1.2'] as const,
};
export const TRUSTTAGS_FILE_PROFILE = {
  providerKey: 'trusttags-file', profileVersion: 'trusttags-csv-v1',
  columns: {
    product: 'product', gtin: 'gtin', batch: 'batch', expiry: 'expiry', serial: 'serial',
    sscc: 'sscc', packagingLevel: 'packaging_level', productRegistration: 'product_registration_id',
    parentSscc: 'parent_sscc', shipmentReference: 'shipment_reference', exportVersion: 'export_version',
  },
  responseColumns: ['record_id', 'sku', 'batch', 'packaging_level', 'parent_sscc', 'status', 'rejection_code', 'rejection_message', 'request_id', 'file_version'],
};

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateKenyaHierarchy(rows: KenyaUnitRow[], expectedPalletSsccs: string[] = [], expected?: { skuId?: string; batch?: string }): KenyaValidation {
  const errors: AdapterFieldError[] = [];
  const serialRows = new Map<string, number>();
  const ssccRows = new Map<string, { row: number; level: string; id: string }>();
  const identitiesByPallet = new Map<string, Set<string>>();
  const boxes = new Set<string>(), cartons = new Set<string>(), pallets = new Set<string>();
  let duplicates = 0;
  const error = (row: number, field: string, code: string, message: string) => errors.push({ row, field, code, message });
  for (const item of rows) {
    if (expected?.skuId && item.skuId !== expected.skuId) error(item.row, 'sku', 'selection_mismatch', 'This shipment includes a different SKU. Select a shipment containing only the chosen SKU.');
    if (expected?.batch && item.batch !== expected.batch) error(item.row, 'batch', 'selection_mismatch', 'This shipment includes a different batch. Select a shipment containing only the chosen batch.');
    const gtin = validateGTIN(String(item.gtin || ''));
    if (!gtin.valid || !gtin.normalized || !/^\d{14}$/.test(gtin.normalized)) error(item.row, 'gtin', 'invalid_gtin', 'Enter a valid numeric GS1 GTIN with the correct check digit.');
    if (!item.productRegistration?.trim()) error(item.row, 'product_registration_id', 'missing_registration', 'Add the Kenya product registration ID for this product.');
    if (!item.batch?.trim()) error(item.row, 'batch', 'missing_batch', 'Batch number is required.');
    if (!validDate(item.mfd)) error(item.row, 'manufacturing_date', 'invalid_mfd', 'Manufacturing date must be a real date in YYYY-MM-DD format.');
    if (!validDate(item.expiry)) error(item.row, 'expiry', 'invalid_expiry', 'Expiry date must be a real date in YYYY-MM-DD format.');
    if (validDate(item.mfd) && validDate(item.expiry) && item.mfd > item.expiry) error(item.row, 'expiry', 'date_order', 'Expiry date must be after the manufacturing date.');
    const serial = item.serial.trim();
    if (!serial || serial.length > 20) error(item.row, 'serial', 'invalid_serial', 'Serial must contain 1 to 20 characters.');
    const serialKey = serial.toUpperCase();
    if (serial && serialRows.has(serialKey)) { duplicates++; error(item.row, 'serial', 'duplicate_serial', `Serial also appears on row ${serialRows.get(serialKey)}.`); }
    else if (serial) serialRows.set(serialKey, item.row);
    const components = [
      ['box', item.boxSscc, item.boxId], ['carton', item.cartonSscc, item.cartonId], ['pallet', item.palletSscc, item.palletId],
    ] as const;
    for (const [level, sscc, id] of components) {
      if (!id || !sscc) { error(item.row, `${level}_sscc`, 'incomplete_hierarchy', `This unit is not linked to a ${level}. Complete Unit → Box → Carton → Pallet before export.`); continue; }
      try { buildSsccElementString(sscc); }
      catch { error(item.row, `${level}_sscc`, 'invalid_sscc', `${level[0].toUpperCase()}${level.slice(1)} SSCC must be 18 digits with a valid GS1 check digit.`); }
      const key = sscc;
      const prior = ssccRows.get(key);
      if (prior && (prior.level !== level || prior.id !== id)) {
        if (prior.id !== id || prior.level !== level) { duplicates++; error(item.row, `${level}_sscc`, 'duplicate_sscc', `This SSCC is also assigned to a different ${prior.level} record.`); }
      } else if (!prior) ssccRows.set(key, { row: item.row, level, id });
    }
    if (item.boxId) boxes.add(item.boxId);
    if (item.cartonId) cartons.add(item.cartonId);
    if (item.palletId) pallets.add(item.palletId);
    const identity = `${item.skuId || item.skuCode}|${gtin.normalized || item.gtin}|${item.batch}|${item.expiry}`;
    if (item.palletSscc) {
      const set = identitiesByPallet.get(item.palletSscc) || new Set<string>(); set.add(identity); identitiesByPallet.set(item.palletSscc, set);
    }
  }
  for (const sscc of expectedPalletSsccs) {
    if (!rows.some((row) => row.palletSscc === sscc)) error(0, 'pallet_sscc', 'empty_pallet', `Pallet ${sscc} has no unit records and cannot be exported.`);
  }
  for (const [sscc, identities] of identitiesByPallet) {
    if (identities.size > 1) {
      const row = rows.find((item) => item.palletSscc === sscc)?.row || 0;
      error(row, 'pallet_sscc', 'mixed_data', `Pallet ${sscc} contains mixed SKU, GTIN, batch, or expiry data.`);
    }
  }
  return { valid: errors.length === 0 && rows.length > 0, errors, duplicates, counts: { units: rows.length, boxes: boxes.size, cartons: cartons.size, pallets: pallets.size } };
}

export function csvEscape(value: unknown) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export function buildTrustTagsCsv(rows: KenyaUnitRow[], options: { shipmentReference?: string | null; mapping?: Record<string, string> } = {}) {
  const map = { ...TRUSTTAGS_FILE_PROFILE.columns, ...(options.mapping || {}) };
  const fields = Object.keys(TRUSTTAGS_FILE_PROFILE.columns) as Array<keyof typeof TRUSTTAGS_FILE_PROFILE.columns>;
  const header = fields.map((field) => map[field]);
  const body = [
    ...rows.map((item) => ({ ...item, packagingLevel: 'unit', sscc: '', parentSscc: item.boxSscc, serial: item.serial })),
    ...uniqueBy(rows, (item) => item.boxId).map((item) => ({ ...item, packagingLevel: 'box', sscc: item.boxSscc, parentSscc: item.cartonSscc, serial: '' })),
    ...uniqueBy(rows, (item) => item.cartonId).map((item) => ({ ...item, packagingLevel: 'carton', sscc: item.cartonSscc, parentSscc: item.palletSscc, serial: '' })),
    ...uniqueBy(rows, (item) => item.palletId).map((item) => ({ ...item, packagingLevel: 'pallet', sscc: item.palletSscc, parentSscc: '', serial: '' })),
  ];
  const value = (row: typeof body[number], field: keyof typeof TRUSTTAGS_FILE_PROFILE.columns) => {
    switch (field) {
      case 'product': return row.skuName || row.skuCode;
      case 'gtin': return row.gtin;
      case 'batch': return row.batch;
      case 'expiry': return row.expiry;
      case 'serial': return row.serial;
      case 'sscc': return row.sscc;
      case 'packagingLevel': return row.packagingLevel;
      case 'productRegistration': return row.productRegistration;
      case 'parentSscc': return row.parentSscc;
      case 'shipmentReference': return options.shipmentReference || '';
      case 'exportVersion': return `${KENYA_ADAPTER.adapterVersion}/${TRUSTTAGS_FILE_PROFILE.profileVersion}`;
    }
  };
  return [header.map(csvEscape).join(','), ...body.map((row) => fields.map((field) => csvEscape(value(row, field))).join(','))].join('\r\n');
}

function uniqueBy<T>(values: T[], getKey: (value: T) => string | null): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const id = getKey(value);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export type ReconciliationRow = { row: number; recordId: string; sku: string; batch: string; packagingLevel: string; parentSscc: string; status: 'accepted' | 'rejected' | 'duplicate' | 'unknown'; rejectionCode: string; rejectionMessage: string; source: Record<string, unknown> };
export function validateTrustTagsResponse(rows: Array<Record<string, unknown>>, knownRecordIds: Set<string>): ReconciliationRow[] {
  const seen = new Set<string>();
  return rows.map((source, index) => {
    const lower = Object.fromEntries(Object.entries(source).map(([key, value]) => [key.trim().toLowerCase(), value]));
    const recordId = String(lower.record_id || lower.serial || lower.sscc || '').trim();
    const rawStatus = String(lower.status || '').trim().toLowerCase();
    const duplicate = Boolean(recordId && seen.has(recordId));
    if (recordId) seen.add(recordId);
    let status: ReconciliationRow['status'];
    if (duplicate) status = 'duplicate';
    else if (!recordId || !knownRecordIds.has(recordId)) status = 'unknown';
    else if (['accepted', 'ok', 'success'].includes(rawStatus)) status = 'accepted';
    else if (['rejected', 'failed', 'error'].includes(rawStatus)) status = 'rejected';
    else status = 'unknown';
    return { row: index + 2, recordId, sku: String(lower.sku || ''), batch: String(lower.batch || ''), packagingLevel: String(lower.packaging_level || ''), parentSscc: String(lower.parent_sscc || ''), status, rejectionCode: String(lower.rejection_code || (status === 'unknown' ? 'UNKNOWN_RECORD_OR_STATUS' : '')), rejectionMessage: String(lower.rejection_message || (status === 'unknown' ? 'Record or status could not be matched to this export.' : '')), source };
  });
}

export function reconcileTrustTagsRows(rows: Array<Record<string, unknown>>, fields: string[], expectedVersion: string, expectedRequestId: string, knownRecordIds: Set<string>, expected?: {
  sku?: string; batch?: string; records?: Map<string, { packagingLevel: string; sku: string; batch: string; parentSscc: string }>;
}) {
  const available = new Set(fields.map((field) => field.trim().toLowerCase()));
  const hasIdentifier = ['record_id','serial','sscc'].some((field) => available.has(field));
  const headerErrors = ['sku','batch','packaging_level','status','file_version']
    .filter((field) => !available.has(field)).map((field) => `Response CSV is missing the required “${field}” column.`);
  if (!hasIdentifier) headerErrors.push('Response CSV must contain a record_id, serial, or sscc column.');
  const repeated = fields.map((field) => field.trim().toLowerCase()).filter((field, index, all) => all.indexOf(field) !== index);
  if (repeated.length) headerErrors.push(`Response CSV contains duplicate headers: ${[...new Set(repeated)].join(', ')}.`);
  if (!rows.length) headerErrors.push('Response CSV contains no data rows.');
  const seen = new Set<string>();
  const results = rows.map((source, index): ReconciliationRow => {
    const lower = Object.fromEntries(Object.entries(source).map(([name, value]) => [name.trim().toLowerCase(), value]));
    const recordId = String(lower.record_id || lower.serial || lower.sscc || '').trim();
    const status = String(lower.status || '').trim().toLowerCase();
    const idKey = recordId.toUpperCase();
    const row: ReconciliationRow = { row: index + 2, recordId, sku: String(lower.sku || ''), batch: String(lower.batch || ''),
      packagingLevel: String(lower.packaging_level || ''), parentSscc: String(lower.parent_sscc || ''), status: 'unknown',
      rejectionCode: '', rejectionMessage: '', source };
    if (headerErrors.length) { row.status = 'rejected'; row.rejectionCode = 'INVALID_HEADERS'; row.rejectionMessage = headerErrors.join(' '); }
    else if (String(lower.request_id || '').trim() && String(lower.request_id).trim() !== expectedRequestId) { row.status = 'rejected'; row.rejectionCode = 'REQUEST_ID_MISMATCH'; row.rejectionMessage = 'This response row references a different export request.'; }
    else if (String(lower.file_version || '').trim() !== expectedVersion) { row.status = 'rejected'; row.rejectionCode = 'FILE_VERSION_MISMATCH'; row.rejectionMessage = `File version must match source export ${expectedVersion}.`; }
    else if (!recordId) { row.status = 'unknown'; row.rejectionCode = 'MISSING_RECORD_ID'; row.rejectionMessage = 'Record identifier is missing.'; }
    else if (seen.has(idKey)) { row.status = 'duplicate'; row.rejectionCode = 'DUPLICATE_RESPONSE_ROW'; row.rejectionMessage = 'This record appears more than once in the response file.'; }
    else if (!knownRecordIds.has(idKey)) { row.status = 'unknown'; row.rejectionCode = 'UNKNOWN_RECORD'; row.rejectionMessage = 'This identifier is not present in the source TrustTags export.'; }
    else if (expected?.sku && row.sku && row.sku !== expected.sku) { row.status = 'rejected'; row.rejectionCode = 'SKU_MISMATCH'; row.rejectionMessage = 'Response SKU does not match the source export.'; }
    else if (expected?.batch && row.batch && row.batch !== expected.batch) { row.status = 'rejected'; row.rejectionCode = 'BATCH_MISMATCH'; row.rejectionMessage = 'Response batch does not match the source export.'; }
    else if (!['unit','box','carton','pallet'].includes(row.packagingLevel.toLowerCase())) { row.status = 'rejected'; row.rejectionCode = 'INVALID_PACKAGING_LEVEL'; row.rejectionMessage = 'Packaging level must be unit, box, carton, or pallet.'; }
    else if (expected?.records?.has(idKey) && expected.records.get(idKey)?.packagingLevel !== row.packagingLevel.toLowerCase()) { row.status = 'rejected'; row.rejectionCode = 'PACKAGING_LEVEL_MISMATCH'; row.rejectionMessage = 'Response packaging level does not match the source export.'; }
    else if (expected?.records?.has(idKey) && row.parentSscc && expected.records.get(idKey)?.parentSscc && row.parentSscc !== expected.records.get(idKey)?.parentSscc) { row.status = 'rejected'; row.rejectionCode = 'PARENT_SSCC_MISMATCH'; row.rejectionMessage = 'Response parent SSCC does not match the source export.'; }
    else if (['accepted','ok','success'].includes(status)) row.status = 'accepted';
    else if (['rejected','failed','error'].includes(status)) { row.status = 'rejected'; row.rejectionCode = String(lower.rejection_code || 'PROVIDER_REJECTED'); row.rejectionMessage = String(lower.rejection_message || 'TrustTags rejected this record.'); }
    else if (['duplicate','dupe'].includes(status)) { row.status = 'duplicate'; row.rejectionCode = String(lower.rejection_code || 'PROVIDER_DUPLICATE'); row.rejectionMessage = String(lower.rejection_message || 'TrustTags marked this record as a duplicate.'); }
    else { row.status = 'unknown'; row.rejectionCode = 'UNKNOWN_STATUS'; row.rejectionMessage = 'The response status must be accepted or rejected.'; }
    if (idKey) seen.add(idKey);
    if (!row.rejectionCode) row.rejectionCode = String(lower.rejection_code || '');
    if (!row.rejectionMessage) row.rejectionMessage = String(lower.rejection_message || '');
    return row;
  });
  return { rows: results, headerErrors };
}
