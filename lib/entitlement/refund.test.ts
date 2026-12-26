import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({ rpc: mock.rpc }) }));
vi.mock('@/lib/usage/tracking', () => ({ trackUsage: async () => undefined }));
import { consumeEntitlementBatch, refundEntitlement, refundEntitlementBatch } from './enforce';
import { UsageType } from './usageTypes';

beforeEach(() => mock.rpc.mockReset());
describe('refund caller contract', () => {
  it('sends the original debit and a stable refund ID on retries', async () => {
    mock.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    const params = { companyId: 'company-a', usageType: UsageType.UNIT_LABEL, quantity: 3, consumptionRequestId: 'debit-1' };
    expect(await refundEntitlement(params)).toEqual({ ok: true });
    expect(await refundEntitlement(params)).toEqual({ ok: true });
    expect(mock.rpc.mock.calls[0]).toEqual(['refund_entitlement', {
      p_company_id: 'company-a', p_metric: 'unit', p_qty: 3,
      p_request_id: 'debit-1:refund', p_consumption_request_id: 'debit-1',
    }]);
    expect(mock.rpc.mock.calls[1]).toEqual(mock.rpc.mock.calls[0]);
  });
  it('rejects missing debit IDs and propagates RPC rejection and errors', async () => {
    const params = { companyId: 'a', usageType: UsageType.UNIT_LABEL, quantity: 1, consumptionRequestId: '' };
    expect((await refundEntitlement(params)).ok).toBe(false);
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.rpc.mockResolvedValueOnce({ data: { ok: false }, error: null });
    expect((await refundEntitlement({ ...params, consumptionRequestId: 'd' })).ok).toBe(false);
    mock.rpc.mockResolvedValueOnce({ data: null, error: { message: 'REFUND_SOURCE_UNAVAILABLE' } });
    await expect(refundEntitlementBatch({ companyId: 'a', items: [{ usageType: UsageType.UNIT_LABEL, quantity: 1, requestId: 'd' }] })).rejects.toThrow('QUOTA_RECONCILIATION_REQUIRED');
  });
  it('retains generated debit IDs when rolling back a partially accepted batch', async () => {
    mock.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'QUOTA_EXCEEDED' } })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    const result = await consumeEntitlementBatch({ companyId: 'a', items: [
      { usageType: UsageType.UNIT_LABEL, quantity: 2 }, { usageType: UsageType.BOX_LABEL, quantity: 1 },
    ] });
    expect(result.ok).toBe(false);
    const debitId = mock.rpc.mock.calls[0][1].p_request_id;
    expect(mock.rpc.mock.calls[2][1]).toMatchObject({ p_consumption_request_id: debitId, p_request_id: `${debitId}:refund`, p_qty: 2 });
  });
  it('reports compensation failure instead of erasing the outstanding debit', async () => {
    mock.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'QUOTA_EXCEEDED' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'refund failed' } });
    const result = await consumeEntitlementBatch({ companyId: 'a', items: [
      { usageType: UsageType.UNIT_LABEL, quantity: 2, requestId: 'original' }, { usageType: UsageType.BOX_LABEL, quantity: 1 },
    ] });
    expect(result.error).toBe('QUOTA_RECONCILIATION_REQUIRED');
    expect(result.consumed[0].requestId).toBe('original');
  });
});
