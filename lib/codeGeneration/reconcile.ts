import type { SupabaseClient } from '@supabase/supabase-js';

export type GenerationEndpoint = 'unit_create' | 'sscc_generate';
export type GenerationRecovery =
  | { kind: 'retry' }
  | { kind: 'failed' }
  | { kind: 'complete'; status: number; payload: Record<string, unknown> }
  | { kind: 'uncertain' };

type QuotaEvidence = {
  fullyRefunded: boolean;
  anyConsumed: boolean;
  cleanSuccess: boolean;
};

function expectedQuota(endpoint: GenerationEndpoint, body: Record<string, unknown>): { total: number; byMetric: Record<string, number> } | null {
  if (endpoint === 'unit_create') {
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) return null;
    return { total: quantity, byMetric: { unit: quantity } };
  }

  const pallets = Number(body.number_of_pallets);
  const cartonsPerPallet = Number(body.cartons_per_pallet || 1);
  const boxesPerCarton = Number(body.boxes_per_carton || 1);
  if (!Number.isInteger(pallets) || pallets <= 0 || !Number.isInteger(cartonsPerPallet) || cartonsPerPallet <= 0 || !Number.isInteger(boxesPerCarton) || boxesPerCarton <= 0) return null;
  const box = body.generate_box === true ? pallets * cartonsPerPallet * boxesPerCarton : 0;
  const carton = body.generate_carton === true ? pallets * cartonsPerPallet : 0;
  const pallet = body.generate_pallet === true ? pallets : 0;
  const total = box + carton + pallet;
  if (total <= 0) return null;
  return { total, byMetric: { box, carton, pallet } };
}

function quotaEvidence(endpoint: GenerationEndpoint, key: string, rows: any[]): QuotaEvidence | null {
  const prefix = `${endpoint}:${key}:`;
  const consumed = new Map<string, { metric: string; quantity: number }>();
  const refunded = new Map<string, number>();
  let anyConsumed = false;

  for (const row of rows) {
    if (typeof row.request_id !== 'string' || !row.request_id.startsWith(prefix)) continue;
    const suffix = row.request_id.slice(prefix.length);
    const isRefund = row.operation === 'refund';
    const sourceSuffix = isRefund ? suffix.replace(/:refund$/, '') : suffix;
    if (isRefund && sourceSuffix === suffix) return null;
    if (endpoint === 'unit_create' ? !/^batch:\d+$/.test(sourceSuffix) : !/^(box|carton|pallet)$/.test(sourceSuffix)) return null;
    if (!['consume', 'refund'].includes(row.operation) || row.response_json?.ok !== true) return null;
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) return null;
    const metric = endpoint === 'unit_create' ? 'unit' : sourceSuffix;
    if (row.metric !== metric) return null;
    if (isRefund) {
      refunded.set(sourceSuffix, (refunded.get(sourceSuffix) || 0) + quantity);
      continue;
    }
    if (consumed.has(sourceSuffix)) return null;
    consumed.set(sourceSuffix, { metric, quantity });
    anyConsumed = true;
  }

  for (const [source, quantity] of refunded) {
    const debit = consumed.get(source);
    if (!debit || quantity > debit.quantity) return null;
  }
  const fullyRefunded = [...consumed].every(([source, debit]) => (refunded.get(source) || 0) === debit.quantity) &&
    [...refunded.keys()].every(source => consumed.has(source));
  const cleanSuccess = refunded.size === 0;
  return { fullyRefunded, anyConsumed, cleanSuccess };
}

function replayMatches(replay: any, endpoint: GenerationEndpoint, batch: any, labels: any[], expected: { total: number; byMetric: Record<string, number> }) {
  if (!replay) return true;
  if (replay.status_code !== 200 || replay.response_snapshot_json?.success !== true) return false;
  const data = replay.response_snapshot_json.data || replay.response_snapshot_json;
  if (data.batch_no !== batch.batch_no || data.generation_batch_id !== batch.id) return false;
  if (endpoint === 'unit_create') {
    const items = data.items || replay.response_snapshot_json.items;
    return Array.isArray(items) && items.length === expected.total && items.every((item: any) => labels.some(row => row.serial === item.serial));
  }
  const levels = ['boxes', 'cartons', 'pallets'] as const;
  return levels.every(level => {
    const expectedCount = expected.byMetric[level.slice(0, -1)] || 0;
    const items = data[level];
    const persisted = labels.filter(row => row.level === level);
    return Array.isArray(items) && items.length === expectedCount && items.length === persisted.length &&
      items.every((item: any) => persisted.some(row => row.id === item.id && row.sscc === item.sscc));
  });
}

// Read-only reconciliation. Missing rows, failed reads, partial writes, or
// mismatched replay evidence remain uncertain and cannot authorize new work.
export async function reconcileGenerationAttempt(
  db: SupabaseClient,
  endpoint: GenerationEndpoint,
  companyId: string,
  actorId: string,
  key: string,
  requestHash: string,
  body: Record<string, unknown>,
): Promise<GenerationRecovery> {
  const expected = expectedQuota(endpoint, body);
  if (!expected) return { kind: 'uncertain' };
  const [batchResult, replayResult, quotaResult] = await Promise.all([
    db.from('code_generation_batches').select('id,batch_no,status,requested_qty,generated_qty,generation_family,created_by,sku_code_snapshot,product_batch_snapshot,code_mode,symbol_type').eq('company_id', companyId).eq('request_id', key),
    db.from('user_idempotency_keys').select('request_hash,status_code,response_snapshot_json').eq('user_id', actorId).eq('endpoint', endpoint).eq('idempotency_key', key).maybeSingle(),
    db.from('entitlement_operation_log').select('operation,quantity,request_id,metric,response_json').eq('company_id', companyId).like('request_id', `${endpoint}:${key}:%`),
  ]);
  if (batchResult.error || replayResult.error || quotaResult.error) return { kind: 'uncertain' };

  const batches = batchResult.data || [];
  const replay = replayResult.data;
  const quotaRows = quotaResult.data || [];
  if (batches.length > 1 || (replay && replay.request_hash !== requestHash)) return { kind: 'uncertain' };
  if (!batches.length) return !replay && quotaRows.length === 0 ? { kind: 'retry' } : { kind: 'uncertain' };
  const batch = batches[0];
  const family = endpoint === 'unit_create' ? 'UNIT' : 'SSCC';
  if (batch.generation_family !== family || batch.created_by !== actorId || Number(batch.requested_qty) !== expected.total) return { kind: 'uncertain' };

  const exactQuotaRows = quotaRows.filter((row: any) => typeof row.request_id === 'string' && row.request_id.startsWith(`${endpoint}:${key}:`));
  const quota = quotaEvidence(endpoint, key, exactQuotaRows);
  if (!quota) return { kind: 'uncertain' };

  let labels: any[] = [];
  if (endpoint === 'unit_create') {
    const result = await db.from('labels_units').select('id,serial,payload,gs1_payload,code_mode,created_at')
      .eq('company_id', companyId).eq('generation_batch_id', batch.id)
      .order('created_at', { ascending: true }).order('id', { ascending: true });
    if (result.error) return { kind: 'uncertain' };
    labels = (result.data || []).map((row: any) => ({ ...row, level: 'units' }));
  } else {
    const [boxes, cartons, pallets] = await Promise.all([
      db.from('boxes').select('id,sscc,sscc_with_ai,created_at').eq('company_id', companyId).eq('generation_batch_id', batch.id).order('created_at', { ascending: true }).order('id', { ascending: true }),
      db.from('cartons').select('id,sscc,sscc_with_ai,created_at').eq('company_id', companyId).eq('generation_batch_id', batch.id).order('created_at', { ascending: true }).order('id', { ascending: true }),
      db.from('pallets').select('id,sscc,sscc_with_ai,created_at').eq('company_id', companyId).eq('generation_batch_id', batch.id).order('created_at', { ascending: true }).order('id', { ascending: true }),
    ]);
    if (boxes.error || cartons.error || pallets.error) return { kind: 'uncertain' };
    labels = [
      ...(boxes.data || []).map((row: any) => ({ ...row, level: 'boxes' })),
      ...(cartons.data || []).map((row: any) => ({ ...row, level: 'cartons' })),
      ...(pallets.data || []).map((row: any) => ({ ...row, level: 'pallets' })),
    ];
  }

  if (replay && !replayMatches(replay, endpoint, batch, labels, expected)) return { kind: 'uncertain' };
  const consumedByMetric = new Map<string, number>();
  for (const row of exactQuotaRows) {
    if (row.operation === 'consume' && row.response_json?.ok === true) consumedByMetric.set(row.metric, (consumedByMetric.get(row.metric) || 0) + Number(row.quantity));
  }
  const quotaMatchesSuccess = quota.cleanSuccess && Object.entries(expected.byMetric).every(([metric, quantity]) => (consumedByMetric.get(metric) || 0) === quantity) &&
    [...consumedByMetric].every(([metric, quantity]) => quantity === (expected.byMetric[metric] || 0));

  if (['FAILED', 'PARTIAL_FAILED', 'PENDING'].includes(batch.status) && labels.length === 0 && !replay && quota.fullyRefunded) return { kind: 'failed' };
  if (labels.length !== expected.total || !quotaMatchesSuccess || batch.status !== 'SUCCESS' || Number(batch.generated_qty) !== expected.total) {
    if (labels.length === 0 && !replay && !quota.anyConsumed && (batch.status === 'PENDING' || batch.status === 'FAILED')) {
      return batch.status === 'FAILED' ? { kind: 'failed' } : { kind: 'retry' };
    }
    return { kind: 'uncertain' };
  }

  if (replay) return { kind: 'complete', status: replay.status_code, payload: replay.response_snapshot_json };
  if (endpoint === 'unit_create') {
    const items = labels.map(row => ({ serial: row.serial, gs1: row.payload || row.gs1_payload, payload: row.payload || row.gs1_payload, code_mode: row.code_mode }));
    const data = { batch_no: batch.batch_no, batch_id: batch.id, generation_batch_id: batch.id, status: 'SUCCESS', generated: expected.total, items };
    return { kind: 'complete', status: 200, payload: { success: true, data, ...data } };
  }

  const data = {
    batch_no: batch.batch_no, batch_id: batch.id, generation_batch_id: batch.id, status: 'SUCCESS',
    boxes: labels.filter(row => row.level === 'boxes').map(({ level: _level, created_at: _createdAt, ...row }) => row),
    cartons: labels.filter(row => row.level === 'cartons').map(({ level: _level, created_at: _createdAt, ...row }) => row),
    pallets: labels.filter(row => row.level === 'pallets').map(({ level: _level, created_at: _createdAt, ...row }) => row),
  };
  return { kind: 'complete', status: 200, payload: { success: true, data, ...data } };
}

export async function reconcileUnitAttempt(db: SupabaseClient, companyId: string, actorId: string, key: string, requestHash: string, quantity: number): Promise<GenerationRecovery> {
  return reconcileGenerationAttempt(db, 'unit_create', companyId, actorId, key, requestHash, { quantity });
}
