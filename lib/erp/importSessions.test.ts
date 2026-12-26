import { describe, expect, it, vi } from 'vitest';
import { beginErpImportSession } from './importSessions';

function client(existing: any) {
  const update = vi.fn();
  const supabase: any = { from: vi.fn(() => ({
    select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: existing, error: null }) }) }) }) }),
    update: (payload: any) => { update(payload); return { eq: () => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: existing.id }, error: null }) }) }) }) }) }; },
    insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'new-session' }, error: null }) }) }),
  })) };
  return { supabase, update };
}

describe('ERP import idempotency recovery', () => {
  it('recovers a stale processing request with a compare-and-set lease', async () => {
    const updatedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const mock = client({ id: 'stale', request_hash: 'hash', status: 'processing', response_status: 202, error_message: null, result_json: null, updated_at: updatedAt });
    const result = await beginErpImportSession({ supabase: mock.supabase, companyId: 'company', actor: 'actor', importType: 'unit', idempotencyKey: 'request-1', requestHash: 'hash', totalRows: 1 });
    expect(result).toEqual({ mode: 'new', sessionId: 'stale' });
    expect(mock.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'processing' }));
  });

  it('keeps a fresh request in progress and does not run a second worker', async () => {
    const mock = client({ id: 'fresh', request_hash: 'hash', status: 'processing', response_status: 202, error_message: null, result_json: null, updated_at: new Date().toISOString() });
    const result = await beginErpImportSession({ supabase: mock.supabase, companyId: 'company', actor: 'actor', importType: 'unit', idempotencyKey: 'request-1', requestHash: 'hash', totalRows: 1 });
    expect(result).toEqual({ mode: 'in_progress', sessionId: 'fresh' });
    expect(mock.update).not.toHaveBeenCalled();
  });
});
