import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/entitlement/enforce', () => ({ refundEntitlement: async () => ({ ok: false }) }));
import { deleteConfirmedRows, insertConfirmedRows, requireRefund } from './compensation';
import { UsageType } from '@/lib/entitlement/usageTypes';

function client(result: any) {
  const chain: any = { delete: vi.fn(() => chain), eq: vi.fn(() => chain), in: vi.fn(() => chain),
    insert: vi.fn(() => chain), select: vi.fn(async () => result) };
  return { admin: { from: vi.fn(() => chain) } as any, chain };
}
describe('generation compensation safety', () => {
  it('scopes deletion to the company and confirms every requested ID', async () => {
    const { admin, chain } = client({ data: [{ id: 'one' }], error: null });
    await deleteConfirmedRows(admin, 'boxes', 'company-a', ['one']);
    expect(chain.eq).toHaveBeenCalledWith('company_id', 'company-a');
    await expect(deleteConfirmedRows(admin, 'boxes', 'company-a', ['one', 'two'])).rejects.toThrow('QUOTA_RECONCILIATION_REQUIRED');
  });
  it('does not compensate uncertain inserts or truncated representations', async () => {
    for (const result of [{ error: { code: 'ETIMEDOUT' } }, { error: { code: '40003' } }, { data: [], error: null }, { data: null, error: null }]) {
      const { admin } = client(result); const rollback = vi.fn();
      await expect(insertConfirmedRows(admin, 'boxes', [{ id: 'x' }], rollback)).rejects.toThrow('INSERT_OUTCOME_UNKNOWN');
      expect(rollback).not.toHaveBeenCalled();
    }
  });
  it('rolls back confirmed PostgreSQL rejections and preserves successful inserts', async () => {
    const rejection = { code: '23505', message: 'duplicate' };
    const rollback = vi.fn();
    await expect(insertConfirmedRows(client({ error: rejection }).admin, 'boxes', [{ id: 'x' }], rollback)).rejects.toEqual(rejection);
    expect(rollback).toHaveBeenCalledOnce();
    expect(await insertConfirmedRows(client({ data: [{ id: 'x' }], error: null }).admin, 'boxes', [{ id: 'x' }], rollback)).toEqual([{ id: 'x' }]);
  });
  it('does not treat a rejected refund as successful compensation', async () => {
    await expect(requireRefund({ companyId: 'a', usageType: UsageType.UNIT_LABEL, quantity: 1, consumptionRequestId: 'd' })).rejects.toThrow('QUOTA_RECONCILIATION_REQUIRED');
  });
});
