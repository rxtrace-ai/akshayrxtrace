import type { SupabaseClient } from '@supabase/supabase-js';
import { confirmedRejection } from '@/lib/erp/unitInsert';
import { refundEntitlement } from '@/lib/entitlement/enforce';

export async function requireRefund(params: Parameters<typeof refundEntitlement>[0]) {
  const result = await refundEntitlement(params);
  if (!result.ok) throw new Error('QUOTA_RECONCILIATION_REQUIRED');
}

// A failed or truncated delete response cannot establish that quota is refundable.
export async function deleteConfirmedRows(admin: SupabaseClient, table: string, companyId: string, ids: string[]) {
  if (!ids.length) return;
  const { data, error } = await admin.from(table).delete().eq('company_id', companyId).in('id', ids).select('id');
  const returned = new Set((data || []).map((row: { id: string }) => row.id));
  if (error || returned.size !== ids.length || ids.some(id => !returned.has(id))) {
    throw new Error('QUOTA_RECONCILIATION_REQUIRED');
  }
}

export async function insertConfirmedRows<T extends { id?: string }>(
  admin: SupabaseClient, table: string, rows: T[], rollback: () => Promise<void>
): Promise<T[]> {
  if (!rows.length) return [];
  const { data, error } = await admin.from(table).insert(rows).select();
  if (error) {
    if (!confirmedRejection(error.code)) throw new Error('INSERT_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED');
    await rollback();
    throw error;
  }
  if (!Array.isArray(data) || data.length !== rows.length || data.some(row => !row.id)) {
    throw new Error('INSERT_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED');
  }
  return data as T[];
}
