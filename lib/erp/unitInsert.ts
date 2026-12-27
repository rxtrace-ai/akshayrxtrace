import type { SupabaseClient } from '@supabase/supabase-js';

// Only explicit PostgreSQL rejection codes establish that an INSERT rolled back.
// A transport error/timeout can arrive after commit and must not trigger a refund.
export function confirmedRejection(code?: string) {
  // 40003 is statement_completion_unknown, despite belonging to class 40.
  return typeof code === 'string' && code !== '40003' && /^(22|23|40|42)[A-Z0-9]{3}$/.test(code);
}

export async function insertUnitBatchWithFallback<T extends object>(params: {
  admin: SupabaseClient; batch: T[]; results: { duplicates: number; skipped: number };
}) {
  const { admin, batch, results } = params;
  let inserted = 0;
  const acceptedSerials: string[] = [];
  const duplicateSerials: string[] = [];
  const bulk = await admin.from('labels_units').insert(batch).select('id');
  if (!bulk.error) {
    if (!Array.isArray(bulk.data)) return { inserted, duplicates: 0, acceptedSerials, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    if (bulk.data.length !== batch.length) return { inserted: bulk.data.length, duplicates: 0, acceptedSerials, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    return { inserted: bulk.data.length, duplicates: 0, acceptedSerials: batch.map((row: any) => String(row.serial || '')).filter(Boolean), duplicateSerials, canRefund: true, fatalError: null as string | null };
  }
  if (bulk.error.code !== '23505') {
    return { inserted, duplicates: 0, acceptedSerials, duplicateSerials, canRefund: confirmedRejection(bulk.error.code), fatalError: bulk.error.message || 'Failed to import units' };
  }
  let duplicates = 0;
  for (const row of batch) {
    const result = await admin.from('labels_units').insert(row).select('id');
    if (!result.error) {
      if (!Array.isArray(result.data)) return { inserted, duplicates, acceptedSerials, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      if (result.data.length !== 1) return { inserted, duplicates, acceptedSerials, duplicateSerials, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      inserted += result.data.length;
      if ((row as any).serial) acceptedSerials.push(String((row as any).serial));
    } else if (result.error.code === '23505') {
      duplicates++; results.duplicates++; results.skipped++;
      if ((row as any).serial) duplicateSerials.push(String((row as any).serial));
    } else {
      return { inserted, duplicates, acceptedSerials, duplicateSerials, canRefund: confirmedRejection(result.error.code), fatalError: result.error.message || 'Failed to import unit row' };
    }
  }
  return { inserted, duplicates, acceptedSerials, duplicateSerials, canRefund: true, fatalError: null as string | null };
}
