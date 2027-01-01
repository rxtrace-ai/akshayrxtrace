import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  context: null as any,
  rows: {} as Record<string, any>,
  queries: [] as Array<{ table: string; filters: Array<[string, string]> }>,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1ScanContext: async () => ({ context: state.context }),
  hasPermission: (_context: any, permission: string) => permission === 'shipment.receive' || (permission === 'shipment.dispatch' && state.context?.handsetShipmentDispatchEnabled === true),
}));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const query = { table, filters: [] as Array<[string, string]> };
      state.queries.push(query);
      const builder = {
        select: () => builder,
        eq: (field: string, value: string) => { query.filters.push([field, value]); return builder; },
        maybeSingle: async () => ({ data: state.rows[table] ?? null, error: null }),
      };
      return builder;
    },
  }),
}));

import { GET } from './route';

describe('GET /api/handset/me assignment contract', () => {
  beforeEach(() => {
    state.context = { companyId: 'company-1', handsetId: 'handset-1', handsetPlantId: 'plant-1', handsetLineId: 'line-1', handsetShipmentDispatchEnabled: true };
    state.rows = { companies: { company_name: 'RxTrace Mumbai' }, plants: { name: 'Mumbai Plant' }, plant_production_lines: { name: 'Mumbai Line 1' } };
    state.queries = [];
  });

  it('returns the assigned plant and line with current handset permissions', async () => {
    const response = await GET(new Request('https://example.test/api/handset/me'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      company: { id: 'company-1', name: 'RxTrace Mumbai' },
      plant: { id: 'plant-1', name: 'Mumbai Plant' },
      line: { id: 'line-1', name: 'Mumbai Line 1' },
      permissions: { aggregation: true, shipment_receive: true, shipment_dispatch: true },
      status: 'ACTIVE',
    });
    expect(state.queries.find(query => query.table === 'plant_production_lines')?.filters).toContainEqual(['plant_id', 'plant-1']);
  });

  it('reports an unassigned handset without changing activation', async () => {
    state.context.handsetPlantId = null;
    state.context.handsetLineId = null;
    const response = await GET(new Request('https://example.test/api/handset/me'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ plant: null, line: null, status: 'ACTIVE' });
  });
});
