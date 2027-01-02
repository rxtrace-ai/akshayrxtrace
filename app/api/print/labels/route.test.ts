import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  printAccess: true,
  queries: [] as Array<{ table: string; companyId: string | null }>,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'actor-1', companyId: 'company-1', isOwner: true, seatRole: null }, response: null }),
  hasPermission: () => state.printAccess,
  normalizeEnterpriseRole: () => 'company_admin',
  canUseLine: async () => true,
}));

const sessionId = '00000000-0000-4000-8000-000000000104';
const batchId = '00000000-0000-4000-8000-000000000107';
const masterId = '00000000-0000-4000-8000-000000000106';
const labels = Array.from({ length: 5 }, (_, index) => {
  const serial = `TRUST-${index + 1}`;
  return {
    label_unit_id: `00000000-0000-4000-8000-00000000030${index + 1}`,
    generation_batch_id: batchId,
    unit_sku_master_id: masterId,
    plant_id: 'plant-1', production_line_id: 'line-1',
    gtin: '09506000134352', batch: 'LOT-1', mfd: '2027-01-01', expiry: '2028-01-01', mrp: 12.5,
    serial, payload: `(01)09506000134352(17)280101(10)LOT-1\u001d(21)${serial}`,
  };
});

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Record<string, any> = {};
      const query: any = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters[key] = value; if (key === 'company_id') state.queries.push({ table, companyId: String(value) }); return query; },
        in: (key: string, value: unknown[]) => { filters[key] = value; return query; },
        order: () => query,
        range: () => query,
        maybeSingle: async () => ({ data: table === 'erp_import_sessions' && filters.company_id === 'company-1' && filters.id === sessionId ? { id: sessionId, import_type: 'unit', status: 'completed' } : null, error: null }),
        then: (resolve: (result: any) => void) => {
          let data: any[] = [];
          if (table === 'erp_import_session_labels') data = labels.filter((row) => filters.company_id === 'company-1' && filters.import_session_id === sessionId);
          if (table === 'code_generation_batches') data = [{ id: batchId, plant_id: 'plant-1', production_line_id: 'line-1', sku_code_snapshot: 'SKU-1', product_batch_snapshot: 'LOT-1' }].filter((row) => filters.company_id === 'company-1' && (Array.isArray(filters.id) ? filters.id.includes(row.id) : filters.id === row.id));
          if (table === 'label_dispositions') data = [];
          if (table === 'unit_sku_master') data = [{ id: masterId, sku_code: 'SKU-1' }];
          resolve({ data, error: null });
        },
      };
      return query;
    },
  }),
}));

async function get() {
  const { GET } = await import('./route');
  return GET(new Request(`http://localhost/api/print/labels?import_session_id=${sessionId}`));
}

describe('GET /api/print/labels exact imported session selection', () => {
  beforeEach(() => { state.printAccess = true; state.queries = []; });

  it('returns exactly the five saved imported labels with their original serials and payloads', async () => {
    const response = await get();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.items).toHaveLength(5);
    expect(body.items.map((item: any) => item.serial)).toEqual(['TRUST-1', 'TRUST-2', 'TRUST-3', 'TRUST-4', 'TRUST-5']);
    expect(body.items.map((item: any) => item.id)).toEqual(labels.map((item) => item.label_unit_id));
    expect(body.items[0].payload).toBe(labels[0].payload);
    expect(body.selection).toMatchObject({ import_session_id: sessionId, generation_batch_ids: [batchId], sku_code: 'SKU-1', batch: 'LOT-1' });
    expect(state.queries.every((query) => query.companyId === 'company-1')).toBe(true);
  });

  it('rejects unauthorized label access', async () => {
    state.printAccess = false;
    const response = await get();
    expect(response.status).toBe(403);
    expect(state.queries).toHaveLength(0);
  });
});
