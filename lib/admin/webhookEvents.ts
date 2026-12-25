import type { SupabaseClient } from '@supabase/supabase-js';
import { buildSafeIlikePattern } from '@/lib/api/filter';

const richColumns = 'id, event_id, event_type, processing_status, retry_count, received_at, processed_at, error_message, correlation_id';
const legacyColumns = 'id, event_id, event_type, processed, created_at';

export async function readWebhookEvents(db: SupabaseClient, options: {
  from: number; to: number; status: string; type: string; search: string;
}) {
  const query = (legacy: boolean) => {
    let q = db.from('webhook_events').select(legacy ? legacyColumns : richColumns, { count: 'exact' })
      .order(legacy ? 'created_at' : 'received_at', { ascending: false });
    if (options.status) q = legacy ? q.eq('processed', options.status === 'processed') : q.eq('processing_status', options.status);
    if (options.type) q = q.ilike('event_type', `%${options.type}%`);
    const pattern = buildSafeIlikePattern(options.search, 80);
    if (pattern) q = legacy ? q.ilike('event_id', pattern) : q.or(`event_id.ilike.${pattern},correlation_id.ilike.${pattern}`);
    return q.range(options.from, options.to);
  };
  const rich = await query(false);
  if (!rich.error) return { ...rich, legacy: false, unsupportedFilter: false };
  const missingColumn = ['42703','PGRST204'].includes(rich.error.code) &&
    /processing_status|retry_count|received_at|processed_at|error_message|correlation_id/.test(rich.error.message);
  if (!missingColumn) return { ...rich, legacy: false, unsupportedFilter: false };
  if (options.status && !['processed','received'].includes(options.status)) {
    return { data: null, count: null, error: null, legacy: true, unsupportedFilter: true };
  }
  const legacy = await query(true);
  return {
    ...legacy, legacy: true, unsupportedFilter: false,
    data: legacy.data?.map((row: any) => ({
      id: row.id, event_id: row.event_id, event_type: row.event_type,
      processing_status: row.processed ? 'processed' : 'received',
      received_at: row.created_at,
      // The legacy schema does not record these values. Do not invent them.
      retry_count: null, processed_at: null, error_message: null, correlation_id: null,
    })) ?? null,
  };
}
