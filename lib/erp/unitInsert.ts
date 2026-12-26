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
  const bulk = await admin.from('labels_units').insert(batch).select('id');
  if (!bulk.error) {
    if (!Array.isArray(bulk.data)) return { inserted, duplicates: 0, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    if (bulk.data.length !== batch.length) return { inserted: bulk.data.length, duplicates: 0, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
    return { inserted: bulk.data.length, duplicates: 0, canRefund: true, fatalError: null as string | null };
  }
  if (bulk.error.code !== '23505') {
    return { inserted, duplicates: 0, canRefund: confirmedRejection(bulk.error.code), fatalError: bulk.error.message || 'Failed to import units' };
  }
  let duplicates = 0;
  for (const row of batch) {
    const result = await admin.from('labels_units').insert(row).select('id');
    if (!result.error) {
      if (!Array.isArray(result.data)) return { inserted, duplicates, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      if (result.data.length !== 1) return { inserted, duplicates, canRefund: false, fatalError: 'INSERT_OUTCOME_UNKNOWN' };
      inserted += result.data.length;
    } else if (result.error.code === '23505') {
      duplicates++; results.duplicates++; results.skipped++;
    } else {
      return { inserted, duplicates, canRefund: confirmedRejection(result.error.code), fatalError: result.error.message || 'Failed to import unit row' };
    }
  }
  return { inserted, duplicates, canRefund: true, fatalError: null as string | null };
}
