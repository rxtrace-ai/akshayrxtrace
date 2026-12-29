import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  companyId: 'company-current',
  userId: 'user-current',
  rpcResult: null as any,
  rpcError: null as any,
  rows: {} as Record<string, any[]>,
  events: [] as string[],
  rpcCalls: [] as any[],
  queries: [] as Array<{ table: string; columns: string; filters: Record<string, any> }>,
  queryErrors: {} as Record<string, any>,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: state.userId, companyId: state.companyId, isOwner: false, seatRole: 'company_admin' } }),
  hasPermission: (_context: any, permission: string) => ['export.epcis', 'regulatory.export', 'regulatory.manage'].includes(permission),
  hasEnterprisePermission: (role: string, permission: string) => role === 'company_admin' && ['export.epcis', 'regulatory.export', 'regulatory.import', 'audit.view'].includes(permission),
  normalizeEnterpriseRole: (role: string) => role === 'company_admin' ? 'company_admin' : null,
  canUsePlant: async () => true,
  canUseLine: async () => true,
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    rpc: async (name: string, args: any) => {
      state.events.push(`rpc:${name}`);
      state.rpcCalls.push({ name, args });
      return { data: state.rpcResult, error: state.rpcError };
    },
    from: (table: string) => {
      state.events.push(`from:${table}`);
      const filters: Record<string, any> = {};
      const queryRecord = { table, columns: '', filters };
      state.queries.push(queryRecord);
      const rows = () => (state.rows[table] || []).filter((row) => Object.entries(filters).every(([key, value]) => {
        if (Array.isArray(value)) return value.includes(row[key]);
        if (value && typeof value === 'object' && 'is' in value) return row[key] === value.is;
        return row[key] === value;
      }));
      const result = () => ({ data: rows(), error: state.queryErrors[table] || null });
      const query: any = {
        select: (columns: string) => { queryRecord.columns = columns; return query; },
        eq: (key: string, value: any) => { filters[key] = value; return query; },
        is: (key: string, value: any) => { filters[key] = { is: value }; return query; },
        in: (key: string, value: any[]) => { filters[key] = value; return query; },
        order: () => query,
        limit: () => query,
        range: async () => result(),
        maybeSingle: async () => ({ data: rows()[0] || null, error: state.queryErrors[table] || null }),
        then: (resolve: (value: any) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
      };
      return query;
    },
  }),
}));

const request = () => new Request('http://localhost/api/kenya-trusttags/exchange');

describe('GET /api/kenya-trusttags/exchange', () => {
  beforeEach(() => {
    state.rpcResult = {
      status: 'file_exchange_ready',
      message: 'TrustTags file exchange ready; live API not configured',
      provider_key: 'trusttags',
      mode: 'file_exchange',
      enabled: true,
      protocol_confirmed: false,
      connection_status: 'not_configured',
      live_api_configured: false,
    };
    state.rpcError = null;
    state.rows = {};
    state.events = [];
    state.rpcCalls = [];
    state.queries = [];
    state.queryErrors = {};
  });

  it('bootstraps an unconfigured authenticated company before reading profiles and returns Company Admin access', async () => {
    const { GET } = await import('./route');
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.configuration).toMatchObject({ status: 'file_exchange_ready', provider_key: 'trusttags', mode: 'file_exchange' });
    expect(body.permissions.canConfigure).toBe(true);
    expect(body.permissions.canExport).toBe(true);
    expect(state.rpcCalls).toEqual([{ name: 'bootstrap_kenya_trusttags_company', args: { p_company_id: 'company-current', p_actor_id: 'user-current' } }]);
    expect(state.events.indexOf('rpc:bootstrap_kenya_trusttags_company')).toBeLessThan(state.events.indexOf('from:regulatory_file_profiles'));
    expect(state.events.indexOf('rpc:bootstrap_kenya_trusttags_company')).toBeLessThan(state.events.indexOf('from:regulatory_adapter_profiles'));
    expect(state.queries.filter(({ table }) => ['regulatory_export_manifests', 'regulatory_import_sessions'].includes(table)).every(({ filters }) => filters.company_id === 'company-current')).toBe(true);
  });

  it('loads an already configured company without replacing existing adapter or file profiles', async () => {
    state.rpcResult = { ...state.rpcResult, mode: 'production', enabled: false, live_api_configured: true, message: 'TrustTags file exchange ready; existing live API settings preserved' };
    state.rows.regulatory_adapter_profiles = [{ company_id: 'company-current', country_code: 'KE', id: 'adapter-1', profile_key: 'kenya-custom', adapter_version: 'ke-custom-v2', enabled: false, configuration: { custom: true }, updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }];
    state.rows.regulatory_file_profiles = [{ company_id: 'company-current', country_code: 'KE', provider_key: 'trusttags-file', profile_version: 'trusttags-custom-v2', column_mapping: { serial: 'serial_number' }, created_at: '2026-01-01T00:00:00Z' }];
    const { GET } = await import('./route');
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.configuration).toMatchObject({ mode: 'production', enabled: false, live_api_configured: true });
    expect(body.adapterProfile).toMatchObject({ profile_key: 'kenya-custom', adapter_version: 'ke-custom-v2', enabled: false });
    expect(body.fileProfile).toEqual({ version: 'trusttags-custom-v2', mapping: { serial: 'serial_number' } });
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.queries.find(({ table }) => table === 'regulatory_adapter_profiles')?.columns).toContain('profile_key');
    expect(state.queries.find(({ table }) => table === 'regulatory_file_profiles')?.filters.provider_key).toBe('trusttags-file');
  });

  it('returns a safe diagnostic envelope and logs only structured identifiers on load failure', async () => {
    state.rpcError = { code: 'PGRST202', message: 'sensitive database details must stay server side' };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { GET } = await import('./route');
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toMatchObject({ success: false, error: 'Unable to load Kenya / TrustTags exchange.', error_code: 'KENYA_EXCHANGE_LOAD_FAILED' });
    expect(body.request_id).toBeTruthy();
    expect(response.headers.get('x-request-id')).toBe(body.request_id);
    expect(JSON.stringify(body)).not.toContain('sensitive database details');
    expect(log).toHaveBeenCalledWith('kenya_exchange_get_failed', expect.stringContaining('KENYA_EXCHANGE_LOAD_FAILED'));
    expect(log.mock.calls[0][1]).toContain('PGRST202');
    expect(log.mock.calls[0][1]).not.toContain('sensitive database details');
    log.mockRestore();
  });

  it('logs the failing exchange-options operation for an undefined column without exposing database details', async () => {
    state.queryErrors.skus = { code: '42703', message: 'column private_schema_detail does not exist' };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { GET } = await import('./route');
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toMatchObject({ success: false, error_code: 'KENYA_EXCHANGE_LOAD_FAILED' });
    expect(JSON.stringify(body)).not.toContain('private_schema_detail');
    expect(log.mock.calls[0][1]).toContain('42703');
    expect(log.mock.calls[0][1]).toContain('exchange_options.skus');
    expect(log.mock.calls[0][1]).not.toContain('private_schema_detail');
    log.mockRestore();
  });
});
