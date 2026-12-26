import { describe, expect, it, vi } from 'vitest';
import { reconcileUnitAttempt } from './reconcile';

function database(rows: Record<string, unknown>) {
  const from = vi.fn((table: string) => {
    const result = { data: rows[table] ?? [], error: null };
    const query: any = {
      select: () => query, eq: () => query, like: () => query, order: () => query,
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
      then: (resolve: (value: unknown) => void) => resolve(result),
    };
    return query;
  });
  return { db: { from } as any, from };
}

describe('unit operation reconciliation evidence', () => {
  const args = ['company-a', 'user-a', '875d16c6-87d6-4c70-960f-ef5e1fdc694d', 'hash', 1] as const;

  it('allows the supplied processing claim to retry when all linked side effects are absent', async () => {
    const { db, from } = database({ code_generation_batches: [], user_idempotency_keys: null, entitlement_operation_log: [] });
    expect(await reconcileUnitAttempt(db, ...args)).toEqual({ kind: 'retry' });
    expect(from).not.toHaveBeenCalledWith('labels_units');
  });

  it('reconstructs a fully committed result without generating another serial', async () => {
    const { db } = database({
      code_generation_batches: [{ id: 'batch-a', batch_no: 'UNIT-1', status: 'SUCCESS', requested_qty: 1, generated_qty: 1, generation_family: 'UNIT', created_by: 'user-a' }],
      user_idempotency_keys: null,
      entitlement_operation_log: [{ operation: 'consume', quantity: 1, request_id: `unit_create:${args[2]}:batch:0`, metric: 'unit', response_json: { ok: true } }],
      labels_units: [{ id: 'label-a', serial: 'serial-a', payload: 'payload-a', gs1_payload: 'payload-a', code_mode: 'GS1' }],
    });
    const result = await reconcileUnitAttempt(db, ...args);
    expect(result.kind).toBe('complete');
    if (result.kind === 'complete') expect(result.payload.data).toMatchObject({ batch_no: 'UNIT-1', generated: 1 });
  });

  it('blocks a partial label insert or a consumed quota without labels', async () => {
    const rows = {
      code_generation_batches: [{ id: 'batch-a', batch_no: 'UNIT-1', status: 'PENDING', requested_qty: 1, generated_qty: 0, generation_family: 'UNIT', created_by: 'user-a' }],
      user_idempotency_keys: null,
      entitlement_operation_log: [{ operation: 'consume', quantity: 1, request_id: `unit_create:${args[2]}:batch:0`, metric: 'unit', response_json: { ok: true } }],
      labels_units: [],
    };
    expect(await reconcileUnitAttempt(database(rows).db, ...args)).toEqual({ kind: 'uncertain' });
  });

  it('does not replay a mismatched idempotency snapshot or refunded consumption', async () => {
    const rows = {
      code_generation_batches: [{ id: 'batch-a', batch_no: 'UNIT-1', status: 'SUCCESS', requested_qty: 1, generated_qty: 1, generation_family: 'UNIT', created_by: 'user-a' }],
      user_idempotency_keys: { request_hash: 'different', status_code: 200, response_snapshot_json: { success: true } },
      entitlement_operation_log: [{ operation: 'consume', quantity: 1, request_id: `unit_create:${args[2]}:batch:0`, metric: 'unit', response_json: { ok: true } }, { operation: 'refund', quantity: 1, request_id: `unit_create:${args[2]}:batch:0:refund`, metric: 'unit', response_json: { ok: true } }],
      labels_units: [{ id: 'label-a', serial: 'serial-a' }],
    };
    expect(await reconcileUnitAttempt(database(rows).db, ...args)).toEqual({ kind: 'uncertain' });
  });
});
