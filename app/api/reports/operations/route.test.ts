import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  authenticated: true,
  role: 'line_supervisor',
  plantIds: ['plant-a'],
  lineIds: ['line-a'],
  companyPlants: [{ id: 'plant-a' }],
  companyLines: [{ id: 'line-a', company_id: 'company-a', plant_id: 'plant-a', is_active: true }],
  rpc: vi.fn(),
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => state.authenticated
    ? { context: { userId: 'actor-a', companyId: 'company-a', isOwner: state.role === 'company_admin', seatRole: state.role } }
    : { response: Response.json({ error: 'Sign in.' }, { status: 401 }) },
  getCurrentUserRole: () => state.role,
  getAccessiblePlantLineIds: async () => ({ plantIds: state.plantIds, lineIds: state.lineIds }),
  hasPermission: (_context: unknown, permission: string) => permission === 'sku.view' || permission === 'audit.view' || permission === 'export.reports' || permission === 'codes.generate',
}));

vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({
  rpc: state.rpc,
  from: (table: string) => {
    const filters: Record<string, unknown> = {};
    const result = () => table === 'plants' ? state.companyPlants : state.companyLines;
    const query: any = {
      select: () => query,
      eq: (field: string, value: unknown) => { filters[field] = value; return query; },
      maybeSingle: async () => ({ data: state.companyLines.find((line: any) => Object.entries(filters).every(([field, value]) => line[field] === value)) || null, error: null }),
      then: (resolve: any, reject: any) => Promise.resolve({ data: result(), error: null }).then(resolve, reject),
    };
    return query;
  },
}) }));

import { GET } from './route';

beforeEach(() => {
  state.authenticated = true;
  state.role = 'line_supervisor';
  state.plantIds = ['plant-a'];
  state.lineIds = ['line-a'];
  state.companyPlants = [{ id: 'plant-a' }];
  state.companyLines = [{ id: 'line-a', company_id: 'company-a', plant_id: 'plant-a', is_active: true }];
  state.rpc.mockReset().mockResolvedValue({ data: { production: { units_generated: 4 } }, error: null });
});

describe('operational reports API', () => {
  it('passes tenant, date, and assigned scope to the server-side summary', async () => {
    const response = await GET(new Request('http://localhost/api/reports/operations?from=2026-12-01&to=2026-12-29'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.summary.production.units_generated).toBe(4);
    expect(state.rpc).toHaveBeenCalledWith('phase44_operational_summary', expect.objectContaining({
      p_company_id: 'company-a', p_plant_ids: [], p_line_ids: ['line-a'], p_include_company_scope: false,
    }));
  });

  it('rejects inaccessible plant and cross-company summary filters', async () => {
    const plant = await GET(new Request('http://localhost/api/reports/operations?plant_id=plant-b'));
    expect(plant.status).toBe(403);
    const company = await GET(new Request('http://localhost/api/reports/operations?company_id=company-b'));
    expect(company.status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('rejects unsafe report date ranges', async () => {
    const response = await GET(new Request('http://localhost/api/reports/operations?from=2026-01-01&to=2026-12-29'));
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.error).toMatch(/90 days or less/);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('lets auditors filter any active plant and line in their company and intersects both filters', async () => {
    state.role = 'auditor';
    state.plantIds = [];
    state.lineIds = [];
    const response = await GET(new Request('http://localhost/api/reports/operations?plant_id=plant-a&line_id=line-a'));
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith('phase44_operational_summary', expect.objectContaining({
      p_company_id: 'company-a', p_filter_plant_id: 'plant-a', p_filter_line_id: 'line-a', p_include_company_scope: false,
    }));
    const mismatched = await GET(new Request('http://localhost/api/reports/operations?plant_id=plant-b&line_id=line-a'));
    expect(mismatched.status).toBe(403);
  });

  it('keeps a line supervisor plant filter inside assigned production lines', async () => {
    state.role = 'line_supervisor';
    const response = await GET(new Request('http://localhost/api/reports/operations?plant_id=plant-a'));
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith('phase44_operational_summary', expect.objectContaining({
      p_plant_ids: [], p_line_ids: ['line-a'], p_filter_plant_id: 'plant-a', p_filter_line_id: null,
    }));
  });
});
