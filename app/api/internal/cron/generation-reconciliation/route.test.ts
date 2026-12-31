import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), reconcile: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: mocks.getDb }));
vi.mock('@/lib/codeGeneration/backgroundReconcile', () => ({ reconcileStaleGenerationOperations: mocks.reconcile }));
import { GET, POST } from './route';

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-test-secret');
  mocks.getDb.mockReturnValue({ from: vi.fn() });
  mocks.reconcile.mockResolvedValue({ ok: true, summary: { examined: 2, completed: 1, failed: 1, uncertain: 0, deferred: 0, updated: 2 } });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('generation reconciliation cron endpoint', () => {
  it('requires the configured internal bearer token', async () => {
    expect((await POST(new Request('http://localhost/api/internal/cron/generation-reconciliation'))).status).toBe(401);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it('accepts scheduled GET requests and reports reconciliation counts', async () => {
    const response = await GET(new Request('http://localhost/api/internal/cron/generation-reconciliation', { headers: { authorization: 'Bearer cron-test-secret' } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, examined: 2, completed: 1, failed: 1, uncertain: 0, deferred: 0, updated: 2 });
    expect(mocks.reconcile).toHaveBeenCalledWith(mocks.getDb.mock.results[0].value);
  });
});
