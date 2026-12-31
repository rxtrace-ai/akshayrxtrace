import { describe, expect, it, vi } from 'vitest';
import { reconcileGenerationAttempt, reconcileUnitAttempt } from './reconcile';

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

const unitKey = 'f9e2c57e-9ecc-4d69-9455-75a1b3390f91';
const unitBody = { quantity: 2 };
const unitBatch = { id: 'unit-batch', batch_no: 'UNIT-20261231-1', status: 'FAILED', requested_qty: 2, generated_qty: 0, generation_family: 'UNIT', created_by: 'user-a' };
const unitQuota = [
  { operation: 'consume', quantity: 2, request_id: `unit_create:${unitKey}:batch:0`, metric: 'unit', response_json: { ok: true } },
  { operation: 'refund', quantity: 2, request_id: `unit_create:${unitKey}:batch:0:refund`, metric: 'unit', response_json: { ok: true } },
];

function failedSsccRows() {
  const key = 'sscc-failed-attempt';
  const quota = [
    ['box', 6], ['carton', 3], ['pallet', 1],
  ].flatMap(([level, quantity]) => [
    { operation: 'consume', quantity, request_id: `sscc_generate:${key}:${level}`, metric: level, response_json: { ok: true } },
    { operation: 'refund', quantity, request_id: `sscc_generate:${key}:${level}:refund`, metric: level, response_json: { ok: true } },
  ]);
  return { key, quota };
}

describe('generation operation reconciliation evidence', () => {
  it('allows a request to retry when all request-linked side effects are absent', async () => {
    const { db, from } = database({ code_generation_batches: [], user_idempotency_keys: null, entitlement_operation_log: [] });
    expect(await reconcileUnitAttempt(db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'retry' });
    expect(from).not.toHaveBeenCalledWith('labels_units');
  });

  it('closes the reported zero-label unit failure after the full quota refund', async () => {
    const rows = {
      code_generation_batches: [unitBatch], user_idempotency_keys: null,
      entitlement_operation_log: unitQuota, labels_units: [],
    };
    expect(await reconcileUnitAttempt(database(rows).db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'failed' });

    const batchUpdateLost = { ...rows, code_generation_batches: [{ ...unitBatch, status: 'PENDING' }] };
    expect(await reconcileUnitAttempt(database(batchUpdateLost).db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'failed' });
  });

  it('closes a failed SSCC attempt only after each level debit is fully refunded and no SSCC rows exist', async () => {
    const { key, quota } = failedSsccRows();
    const body = { number_of_pallets: 1, cartons_per_pallet: 3, boxes_per_carton: 2, generate_box: true, generate_carton: true, generate_pallet: true };
    const rows = {
      code_generation_batches: [{ id: 'sscc-batch', batch_no: 'SSCC-1', status: 'FAILED', requested_qty: 10, generated_qty: 0, generation_family: 'SSCC', created_by: 'user-a' }],
      user_idempotency_keys: null, entitlement_operation_log: quota,
      boxes: [], cartons: [], pallets: [],
    };
    expect(await reconcileGenerationAttempt(database(rows).db, 'sscc_generate', 'company-a', 'user-a', key, 'hash', body)).toEqual({ kind: 'failed' });
  });

  it('reconstructs committed unit and SSCC results after lost responses without issuing new labels', async () => {
    const unitRows = {
      code_generation_batches: [{ ...unitBatch, status: 'SUCCESS', generated_qty: 2 }], user_idempotency_keys: null,
      entitlement_operation_log: [{ operation: 'consume', quantity: 2, request_id: `unit_create:${unitKey}:batch:0`, metric: 'unit', response_json: { ok: true } }],
      labels_units: [
        { id: 'unit-1', serial: 'serial-1', payload: 'payload-1', gs1_payload: 'payload-1', code_mode: 'GS1' },
        { id: 'unit-2', serial: 'serial-2', payload: 'payload-2', gs1_payload: 'payload-2', code_mode: 'GS1' },
      ],
    };
    const unit = await reconcileGenerationAttempt(database(unitRows).db, 'unit_create', 'company-a', 'user-a', unitKey, 'hash', unitBody);
    expect(unit.kind).toBe('complete');
    if (unit.kind === 'complete') expect(unit.payload.data).toMatchObject({ generated: 2, items: [{ serial: 'serial-1' }, { serial: 'serial-2' }] });

    const key = 'sscc-completed-attempt';
    const body = { number_of_pallets: 1, cartons_per_pallet: 1, boxes_per_carton: 1, generate_box: true, generate_carton: true, generate_pallet: true };
    const ssccRows = {
      code_generation_batches: [{ id: 'sscc-batch', batch_no: 'SSCC-1', status: 'SUCCESS', requested_qty: 3, generated_qty: 3, generation_family: 'SSCC', created_by: 'user-a' }],
      user_idempotency_keys: null,
      entitlement_operation_log: [
        { operation: 'consume', quantity: 1, request_id: `sscc_generate:${key}:box`, metric: 'box', response_json: { ok: true } },
        { operation: 'consume', quantity: 1, request_id: `sscc_generate:${key}:carton`, metric: 'carton', response_json: { ok: true } },
        { operation: 'consume', quantity: 1, request_id: `sscc_generate:${key}:pallet`, metric: 'pallet', response_json: { ok: true } },
      ],
      boxes: [{ id: 'box-1', sscc: '0001', sscc_with_ai: '(00)0001' }],
      cartons: [{ id: 'carton-1', sscc: '0002', sscc_with_ai: '(00)0002' }],
      pallets: [{ id: 'pallet-1', sscc: '0003', sscc_with_ai: '(00)0003' }],
    };
    const sscc = await reconcileGenerationAttempt(database(ssccRows).db, 'sscc_generate', 'company-a', 'user-a', key, 'hash', body);
    expect(sscc.kind).toBe('complete');
    if (sscc.kind === 'complete') expect(sscc.payload.data).toMatchObject({ boxes: [{ id: 'box-1' }], cartons: [{ id: 'carton-1' }], pallets: [{ id: 'pallet-1' }] });
  });

  it('returns an existing successful immutable replay snapshot unchanged when it matches persisted labels', async () => {
    const payload = { success: true, data: { batch_no: 'UNIT-1', generation_batch_id: 'batch-a', items: [{ serial: 'serial-a' }] } };
    const rows = {
      code_generation_batches: [{ id: 'batch-a', batch_no: 'UNIT-1', status: 'SUCCESS', requested_qty: 1, generated_qty: 1, generation_family: 'UNIT', created_by: 'user-a' }],
      user_idempotency_keys: { request_hash: 'hash', status_code: 200, response_snapshot_json: payload },
      entitlement_operation_log: [{ operation: 'consume', quantity: 1, request_id: `unit_create:${unitKey}:batch:0`, metric: 'unit', response_json: { ok: true } }],
      labels_units: [{ id: 'label-a', serial: 'serial-a' }],
    };
    const result = await reconcileUnitAttempt(database(rows).db, 'company-a', 'user-a', unitKey, 'hash', 1);
    expect(result).toEqual({ kind: 'complete', status: 200, payload });
  });

  it('keeps partial writes, non-refunded consumption, over-refunds, and mismatched replay evidence uncertain', async () => {
    const partial = {
      code_generation_batches: [{ ...unitBatch, status: 'PENDING' }], user_idempotency_keys: null,
      entitlement_operation_log: [{ operation: 'consume', quantity: 2, request_id: `unit_create:${unitKey}:batch:0`, metric: 'unit', response_json: { ok: true } }], labels_units: [],
    };
    expect(await reconcileUnitAttempt(database(partial).db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'uncertain' });

    const overRefund = { ...partial, entitlement_operation_log: [
      { operation: 'consume', quantity: 2, request_id: `unit_create:${unitKey}:batch:0`, metric: 'unit', response_json: { ok: true } },
      { operation: 'refund', quantity: 3, request_id: `unit_create:${unitKey}:batch:0:refund`, metric: 'unit', response_json: { ok: true } },
    ] };
    expect(await reconcileUnitAttempt(database(overRefund).db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'uncertain' });

    const badReplay = { ...partial, code_generation_batches: [{ ...unitBatch, status: 'SUCCESS', generated_qty: 2 }], labels_units: [{ id: 'label-a', serial: 'serial-a' }], user_idempotency_keys: { request_hash: 'different', status_code: 200, response_snapshot_json: { success: true } } };
    expect(await reconcileUnitAttempt(database(badReplay).db, 'company-a', 'user-a', unitKey, 'hash', 2)).toEqual({ kind: 'uncertain' });
  });
});
