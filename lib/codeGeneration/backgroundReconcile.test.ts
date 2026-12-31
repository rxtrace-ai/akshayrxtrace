import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock('./reconcile', () => ({ reconcileGenerationAttempt: mocks.reconcile }));
import { reconcileStaleGenerationOperations } from './backgroundReconcile';

const NOW = Date.parse('2027-01-01T12:00:00.000Z');
const OLD = '2027-01-01T11:30:00.000Z';

let rows: Map<string, any>;
let db: any;
beforeEach(() => {
  rows = new Map([
    ['complete', { id: 'complete', company_id: 'c', actor_id: 'u', endpoint: 'unit_create', request_id: 'complete', request_hash: 'h1', request_body: { quantity: 1 }, state: 'processing', lease_at: OLD, created_at: OLD }],
    ['failed', { id: 'failed', company_id: 'c', actor_id: 'u', endpoint: 'sscc_generate', request_id: 'failed', request_hash: 'h2', request_body: { number_of_pallets: 1 }, state: 'processing', lease_at: OLD, created_at: OLD }],
    ['uncertain', { id: 'uncertain', company_id: 'c', actor_id: 'u', endpoint: 'unit_create', request_id: 'uncertain', request_hash: 'h3', request_body: { quantity: 2 }, state: 'processing', lease_at: OLD, created_at: OLD }],
    ['legacy', { id: 'legacy', company_id: 'c', actor_id: 'u', endpoint: 'unit_create', request_id: 'legacy', request_hash: 'h4', request_body: null, state: 'processing', lease_at: OLD, created_at: OLD }],
    ['active', { id: 'active', company_id: 'c', actor_id: 'u', endpoint: 'unit_create', request_id: 'active', request_hash: 'h5', request_body: { quantity: 1 }, state: 'processing', lease_at: new Date(NOW).toISOString(), created_at: OLD }],
  ]);
  mocks.reconcile.mockImplementation(async (_db: any, _endpoint: string, _company: string, _actor: string, key: string) => {
    if (key === 'complete') return { kind: 'complete', status: 200, payload: { success: true, items: [{ serial: 'committed' }] } };
    if (key === 'failed') return { kind: 'failed' };
    return { kind: 'uncertain' };
  });
  db = {
    from: (table: string) => {
      let action = 'select'; let payload: any; const filters: Record<string, any> = {};
      const query: any = {
        select: () => query,
        update: (value: any) => { action = 'update'; payload = value; return query; },
        eq: (key: string, value: any) => { filters[key] = value; return query; },
        is: (key: string, value: any) => { filters[key] = value; return query; },
        lt: () => query, or: () => query, order: () => query, limit: () => query,
        then: (resolve: any) => {
          if (table !== 'generation_operations' || action !== 'select') return resolve({ data: [], error: null });
          const data = [...rows.values()].filter(row => row.state === filters.state);
          return resolve({ data, error: null });
        },
        maybeSingle: async () => {
          if (table !== 'generation_operations' || action !== 'update') return { data: null, error: null };
          const row = [...rows.values()].find(item => Object.entries(filters).every(([key, value]) => item[key] === value));
          if (row) Object.assign(row, payload);
          return { data: row ? { id: row.id } : null, error: null };
        },
      };
      return query;
    },
  };
});

describe('background stale generation reconciliation', () => {
  it('replays committed results, closes confirmed failures, and retains uncertain operations for later checks', async () => {
    const result = await reconcileStaleGenerationOperations(db, NOW);
    expect(result).toEqual({ ok: true, summary: { examined: 5, completed: 1, failed: 1, uncertain: 2, deferred: 1, updated: 5 } });
    expect(rows.get('complete')).toMatchObject({ state: 'completed', response_status: 200, response_json: { success: true, request_id: 'complete' } });
    expect(rows.get('failed').state).toBe('failed');
    expect(rows.get('uncertain')).toMatchObject({ state: 'processing', reconciliation_checked_at: new Date(NOW).toISOString() });
    expect(rows.get('legacy')).toMatchObject({ state: 'processing', reconciliation_checked_at: new Date(NOW).toISOString() });
    expect(rows.get('active').state).toBe('processing');
    expect(mocks.reconcile).toHaveBeenCalledTimes(3);
  });
});
