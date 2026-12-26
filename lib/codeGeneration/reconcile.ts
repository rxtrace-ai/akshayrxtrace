import type { SupabaseClient } from '@supabase/supabase-js';

type Recovery =
  | { kind: 'retry' }
  | { kind: 'complete'; status: number; payload: Record<string, unknown> }
  | { kind: 'uncertain' };

// Read only evidence. A missing/failed read must never authorize another generation.
export async function reconcileUnitAttempt(db: SupabaseClient, companyId: string, actorId: string, key: string, requestHash: string, quantity: number): Promise<Recovery> {
  const [batchResult, replayResult, quotaResult] = await Promise.all([
    db.from('code_generation_batches').select('id,batch_no,status,requested_qty,generated_qty,generation_family,created_by').eq('company_id', companyId).eq('request_id', key),
    db.from('user_idempotency_keys').select('request_hash,status_code,response_snapshot_json').eq('user_id', actorId).eq('endpoint', 'unit_create').eq('idempotency_key', key).maybeSingle(),
    db.from('entitlement_operation_log').select('operation,quantity,request_id,metric,response_json').eq('company_id', companyId).like('request_id', `unit_create:${key}:batch:%`),
  ]);
  if (batchResult.error || replayResult.error || quotaResult.error) return { kind: 'uncertain' };

  const batches = batchResult.data || [];
  const replay = replayResult.data;
  const prefix = `unit_create:${key}:batch:`;
  const quota = (quotaResult.data || []).filter(row =>
    typeof row.request_id === 'string' && row.request_id.startsWith(prefix) &&
    /^\d+(?::refund)?$/.test(row.request_id.slice(prefix.length)));
  if (batches.length > 1 || (replay && replay.request_hash !== requestHash)) return { kind: 'uncertain' };
  const batch = batches[0];
  if (!batch) return !replay && quota.length === 0 ? { kind: 'retry' } : { kind: 'uncertain' };
  if (batch.generation_family !== 'UNIT' || batch.created_by !== actorId || Number(batch.requested_qty) !== quantity) return { kind: 'uncertain' };

  const labelsResult = await db.from('labels_units')
    .select('id,serial,payload,gs1_payload,code_mode')
    .eq('company_id', companyId).eq('generation_batch_id', batch.id)
    .order('created_at', { ascending: true }).order('id', { ascending: true });
  if (labelsResult.error) return { kind: 'uncertain' };
  const labels = labelsResult.data || [];
  if (labels.length === 0 && quota.length === 0 && !replay && (batch.status === 'PENDING' || batch.status === 'FAILED')) return { kind: 'retry' };

  if (quota.some(row => row.metric !== 'unit')) return { kind: 'uncertain' };
  const consumed = quota.filter(row => row.operation === 'consume' && row.response_json?.ok === true).reduce((sum, row) => sum + Number(row.quantity || 0), 0);
  const refunded = quota.some(row => row.operation === 'refund');
  if (labels.length !== quantity || consumed !== quantity || refunded) return { kind: 'uncertain' };
  if (batch.status !== 'SUCCESS' || Number(batch.generated_qty) !== quantity) return { kind: 'uncertain' };

  if (replay) {
    const payload = replay.response_snapshot_json;
    if (replay.status_code === 200 && payload?.success === true &&
        (payload?.data?.items || payload?.items)?.length === quantity &&
        (payload?.data?.batch_no || payload?.batch_no) === batch.batch_no &&
        (payload?.data?.items || payload?.items).every((item: { serial?: string }) => labels.some(row => row.serial === item.serial))) {
      return { kind: 'complete', status: 200, payload };
    }
    return { kind: 'uncertain' };
  }

  const items = labels.map(row => ({
    serial: row.serial,
    gs1: row.payload || row.gs1_payload,
    payload: row.payload || row.gs1_payload,
    code_mode: row.code_mode,
  }));
  const data = { batch_no: batch.batch_no, status: 'SUCCESS', generated: quantity, items };
  return { kind: 'complete', status: 200, payload: { success: true, data, ...data } };
}
