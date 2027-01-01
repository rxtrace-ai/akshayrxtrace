import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  context: {} as any,
  filters: [] as Array<[string, string]>,
  rows: [] as any[],
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1ScanContext: async () => ({ context: state.context }),
  hasPermission: (_context: any, permission: string) => permission === 'shipment.receive',
  canUsePlant: async (_context: any, plantId: string) => plantId === 'plant-1',
  canUseLine: async (_context: any, plantId: string, lineId: string) => plantId === 'plant-1' && lineId === 'line-1',
  getCurrentUserRole: () => 'operator',
}));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      const builder = {
        select: () => builder,
        eq: (field: string, value: string) => { state.filters.push([field, value]); return builder; },
        order: () => builder,
        limit: () => builder,
        then: (resolve: (value: any) => void) => resolve({
          data: state.rows.filter(row => state.filters.every(([field, value]) => String(row[field]) === value)),
          error: null,
        }),
      };
      return builder;
    },
  }),
}));

import { GET } from './route';

describe('handset shipment number lookup', () => {
  beforeEach(() => {
    state.context = { companyId: 'company-1', handsetId: 'handset-1', handsetPlantId: 'plant-1', handsetLineId: 'line-1' };
    state.filters = [];
    state.rows = [
      { id: 'shipment-1', company_id: 'company-1', plant_id: 'plant-1', production_line_id: 'line-1', shipment_number: 'RX-20270101-000001' },
      { id: 'shipment-2', company_id: 'company-1', plant_id: 'plant-1', production_line_id: 'line-2', shipment_number: 'RX-20270101-000002' },
    ];
  });

  it('finds an exact number inside the assigned plant and line', async () => {
    const response = await GET(new Request('https://example.test/api/shipments?shipment_number=RX-20270101-000001'));
    expect(response.status).toBe(200);
    expect((await response.json()).data.items).toHaveLength(1);
    expect(state.filters).toContainEqual(['shipment_number', 'RX-20270101-000001']);
    expect(state.filters).toContainEqual(['plant_id', 'plant-1']);
    expect(state.filters).toContainEqual(['production_line_id', 'line-1']);
  });

  it('does not return another line shipment', async () => {
    const response = await GET(new Request('https://example.test/api/shipments?shipment_number=RX-20270101-000002'));
    expect(response.status).toBe(200);
    expect((await response.json()).data.items).toEqual([]);
  });

  it('requires an assigned line', async () => {
    state.context.handsetLineId = null;
    const response = await GET(new Request('https://example.test/api/shipments'));
    expect(response.status).toBe(403);
    expect(state.filters).toEqual([]);
  });
});
