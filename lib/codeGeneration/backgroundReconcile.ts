import type { SupabaseClient } from '@supabase/supabase-js';
import { reconcileGenerationAttempt, type GenerationEndpoint } from './reconcile';

const STALE_CLAIM_MS = 20 * 60 * 1000;
const CHECK_COOLDOWN_MS = 60 * 1000;
const BATCH_LIMIT = 100;

export type BackgroundReconcileSummary = {
  examined: number;
  completed: number;
  failed: number;
  uncertain: number;
  deferred: number;
  updated: number;
};

function withRequestId(payload: Record<string, unknown>, requestId: string) {
  return { ...payload, request_id: requestId };
}

export async function reconcileStaleGenerationOperations(
  db: SupabaseClient,
  now = Date.now(),
): Promise<{ ok: true; summary: BackgroundReconcileSummary } | { ok: false; error: string }> {
  const staleBefore = new Date(now - STALE_CLAIM_MS).toISOString();
  const checkAgainBefore = new Date(now - CHECK_COOLDOWN_MS).toISOString();
  const result = await db.from('generation_operations')
    .select('id,company_id,actor_id,endpoint,request_id,request_hash,request_body,state,lease_at,created_at')
    .eq('state', 'processing')
    .lt('created_at', staleBefore)
    .or(`reconciliation_checked_at.is.null,reconciliation_checked_at.lt.${checkAgainBefore}`)
    .order('created_at', { ascending: true })
    .limit(BATCH_LIMIT);
  if (result.error) return { ok: false, error: result.error.message || 'Unable to list stale generation operations' };

  const summary: BackgroundReconcileSummary = { examined: 0, completed: 0, failed: 0, uncertain: 0, deferred: 0, updated: 0 };
  for (const row of result.data || []) {
    summary.examined += 1;
    const currentLease = Date.parse(row.lease_at || row.created_at);
    const checkedAt = new Date(now).toISOString();
    const save = async (patch: Record<string, unknown>) => {
      let query = db.from('generation_operations').update({ ...patch, reconciliation_checked_at: checkedAt })
        .eq('id', row.id).eq('company_id', row.company_id).eq('state', 'processing');
      query = row.lease_at ? query.eq('lease_at', row.lease_at) : query.is('lease_at', null);
      const saved = await query.select('id').maybeSingle();
      if (saved.error) return false;
      return Boolean(saved.data);
    };

    if (!Number.isFinite(currentLease) || now - currentLease < STALE_CLAIM_MS) {
      summary.deferred += 1;
      if (await save({ state: 'processing' })) summary.updated += 1;
      continue;
    }
    const body = row.request_body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      summary.uncertain += 1;
      if (await save({ state: 'processing' })) summary.updated += 1;
      continue;
    }

    const evidence = await reconcileGenerationAttempt(
      db,
      row.endpoint as GenerationEndpoint,
      row.company_id,
      row.actor_id,
      row.request_id,
      row.request_hash,
      body as Record<string, unknown>,
    );
    if (evidence.kind === 'uncertain') {
      summary.uncertain += 1;
      if (await save({ state: 'processing' })) summary.updated += 1;
      continue;
    }
    if (evidence.kind === 'complete') {
      const updated = await save({
        state: 'completed', response_status: evidence.status,
        response_json: withRequestId(evidence.payload, row.request_id), completed_at: new Date(now).toISOString(),
      });
      if (updated) { summary.completed += 1; summary.updated += 1; }
      else summary.deferred += 1;
      continue;
    }
    const updated = await save({ state: 'failed' });
    if (updated) { summary.failed += 1; summary.updated += 1; }
    else summary.deferred += 1;
  }
  return { ok: true, summary };
}
