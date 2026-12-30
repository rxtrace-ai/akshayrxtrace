import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticated: true, audit: vi.fn(), rpc: vi.fn(), queries: [] as any[],
}));
vi.mock('@/lib/audit', () => ({ writeAuditLog: mocks.audit }));
vi.mock('pdfkit', () => ({ default: class {} }));
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: async () => ({
  auth: { getUser: async () => ({ data: { user: mocks.authenticated ? { id: 'owner-a', email: 'owner-a@example.test' } : null }, error: null }) },
}) }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({
  rpc: mocks.rpc,
  from: (table: string) => {
    const filters: Record<string, unknown> = {};
    mocks.queries.push({ table, filters });
    const result = () => ({ error: null, data: table === 'companies'
      ? (filters.user_id === 'owner-a' ? { id: 'company-a' } : null)
      : [] });
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters[k] = v; return q; },
      maybeSingle: async () => result(),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return q;
  },
}) }));
import { GET as trace } from '@/app/api/reports/trace/route';
import { GET as recall } from '@/app/api/reports/recall/route';

beforeEach(() => {
  mocks.authenticated = true; mocks.queries = [];
  mocks.audit.mockReset(); mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: [], error: null });
});

describe('report authentication and tenant boundary', () => {
  it.each([['trace', trace], ['recall', recall]] as const)('%s rejects unauthenticated callers', async (_, handler) => {
    mocks.authenticated = false;
    expect((await handler(new Request('http://localhost/api/reports/test?code=BUNIT&format=csv&batch=B'))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.queries).toHaveLength(0);
  });
  it('trace supplies the authenticated company to the RPC and cannot spoof the audit actor', async () => {
    const response = await trace(new Request('http://localhost/api/reports/trace?code=BUNIT&format=csv&company_id=company-b', {
      headers: { 'x-actor': 'owner-b' },
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('Level,Code,Parent Level,Parent Code');
    expect(mocks.rpc).toHaveBeenCalledWith('full_trace_hierarchy', { p_company_id: 'company-a', p_code: 'BUNIT' });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-a', actor: 'owner-a' }));
  });
  it('recall scopes unit and pallet reads and cannot spoof the audit actor', async () => {
    const response = await recall(new Request('http://localhost/api/reports/recall?batch=B&pallet=BP&company_id=company-b', {
      headers: { 'x-actor': 'owner-b' },
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('Serial,GTIN,SKU ID,Batch,Box SSCC,Carton SSCC,Pallet SSCC');
    const tenantQueries = mocks.queries.filter(q => q.table !== 'companies' && q.filters.company_id !== undefined);
    expect(tenantQueries.map(q => q.table)).toEqual(['labels_units', 'packaging_hierarchy']);
    for (const q of tenantQueries) expect(q.filters.company_id).toBe('company-a');
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-a', actor: 'owner-a' }));
  });
});
