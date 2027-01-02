import type { SupabaseClient } from '@supabase/supabase-js';

// Explicit allowlist of columns present on the migrated public.labels_units table.
// sku_code belongs to generation-batch snapshots, not labels_units.
export const LABELS_UNIT_INSERT_COLUMNS = [
  'company_id', 'sku_id', 'unit_sku_master_id', 'generation_batch_id', 'import_session_id',
  'plant_id', 'production_line_id', 'gtin', 'batch', 'mfd', 'expiry', 'mrp', 'serial',
  'gs1_payload', 'code_mode', 'payload',
] as const;

export function toLabelsUnitInsertRow(source: Record<string, unknown>) {
  return {
    company_id: source.company_id,
    sku_id: source.sku_id,
    unit_sku_master_id: source.unit_sku_master_id,
    generation_batch_id: source.generation_batch_id,
    import_session_id: source.import_session_id,
    plant_id: source.plant_id,
    production_line_id: source.production_line_id,
    gtin: source.gtin,
    batch: source.batch,
    mfd: source.mfd,
    expiry: source.expiry,
    mrp: source.mrp,
    serial: source.serial,
    gs1_payload: source.gs1_payload,
    code_mode: source.code_mode,
    payload: source.payload,
  };
}

// Only explicit PostgreSQL rejection codes establish that an INSERT rolled back.
// A transport error/timeout can arrive after commit and must not trigger a refund.
export function confirmedRejection(code?: string) {
  // 40003 is statement_completion_unknown, despite belonging to class 40.
  return code === 'PGRST204' || (typeof code === 'string' && code !== '40003' && /^(22|23|40|42)[A-Z0-9]{3}$/.test(code));
}

export async function insertUnitBatchWithFallback<T extends object>(params: {
  admin: SupabaseClient; batch: T[]; results: { duplicates: number; skipped: number };
}) {
  const { admin, batch, results } = params;
  let inserted = 0;
  const acceptedSerials: string[] = [];
  const acceptedLabels: Array<{ id: string; serial: string; gtin: string; payload: string }> = [];
  const duplicateSerials: string[] = [];
  const bulk = await admin.from('labels_units').insert(batch).select('id,serial,gtin,payload');
  if (!bulk.error) {
    if (!Array.isArray(bulk.data)) return { inserted, duplicates: 0, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    if (bulk.data.length !== batch.length || bulk.data.some((row: any) => !row?.id || !row?.serial || !row?.payload)) return { inserted: bulk.data.length, duplicates: 0, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    const key = (gtin: unknown, serial: unknown) => `${String(gtin || '')}\u0000${String(serial || '')}`;
    const byIdentifier = new Map(bulk.data.map((row: any) => [key(row.gtin, row.serial), { id: String(row.id), serial: String(row.serial), gtin: String(row.gtin), payload: String(row.payload) }]));
    if (byIdentifier.size !== batch.length || batch.some((row: any) => !byIdentifier.has(key(row.gtin, row.serial)))) return { inserted: bulk.data.length, duplicates: 0, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    acceptedLabels.push(...batch.map((row: any) => byIdentifier.get(key(row.gtin, row.serial))!));
    acceptedSerials.push(...acceptedLabels.map((label) => label.serial));
    return { inserted: bulk.data.length, duplicates: 0, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: true, fatalError: null as string | null };
  }
  if (bulk.error.code !== '23505') {
    return { inserted, duplicates: 0, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: confirmedRejection(bulk.error.code), fatalError: bulk.error.message || 'Failed to import units' };
  }
  let duplicates = 0;
  for (const row of batch) {
    const result = await admin.from('labels_units').insert(row).select('id,serial,gtin,payload');
    if (!result.error) {
      if (!Array.isArray(result.data)) return { inserted, duplicates, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      if (result.data.length !== 1 || !result.data[0]?.id || !result.data[0]?.serial || !result.data[0]?.gtin || !result.data[0]?.payload || String(result.data[0].serial) !== String((row as any).serial) || String(result.data[0].gtin) !== String((row as any).gtin)) return { inserted, duplicates, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      inserted += result.data.length;
      acceptedSerials.push(String(result.data[0].serial));
      acceptedLabels.push({ id: String(result.data[0].id), serial: String(result.data[0].serial), gtin: String(result.data[0].gtin), payload: String(result.data[0].payload) });
    } else if (result.error.code === '23505') {
      duplicates++; results.duplicates++; results.skipped++;
      if ((row as any).serial) duplicateSerials.push(String((row as any).serial));
    } else {
      return { inserted, duplicates, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: confirmedRejection(result.error.code), fatalError: result.error.message || 'Failed to import unit row' };
    }
  }
  return { inserted, duplicates, acceptedSerials, acceptedLabels, duplicateSerials, canRefund: true, fatalError: null as string | null };
}
