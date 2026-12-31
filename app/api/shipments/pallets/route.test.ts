import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rows: {} as Record<string, any[]>,
  selects: {} as Record<string, string>,
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const builder: any = {
        select: (columns: string) => { mocks.selects[table] = columns; return builder; },
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        order: () => builder,
        limit: () => builder,
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          Promise.resolve({ data: mocks.rows[table] || [], error: null }).then(resolve, reject),
      };
      return builder;
    },
  }),
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: vi.fn(async () => ({ context: { companyId: 'company-1', seatRole: 'company_admin', isOwner: false }, response: null })),
  hasPermission: () => true,
  normalizeEnterpriseRole: () => 'company_admin',
  canUsePlant: vi.fn(async () => true),
  canUseLine: vi.fn(async () => true),
}));

import { GET } from './route';

function completePalletRows() {
  const masterId = 'master-1';
  return {
    pallets: [{ id: 'pallet-1', sscc: 'pallet-sscc', sku_id: null, unit_sku_master_id: masterId, created_at: '2027-01-20T10:00:00Z', plant_id: 'plant-1', production_line_id: 'line-1' }],
    shipment_pallets: [],
    cartons: [{ id: 'carton-1', pallet_id: 'pallet-1', sku_id: null, unit_sku_master_id: masterId }],
    boxes: [{ id: 'box-1', carton_id: 'carton-1', sku_id: null, unit_sku_master_id: masterId }],
    labels_units: [{ id: 'unit-1', box_id: 'box-1', sku_id: null, unit_sku_master_id: masterId, gtin: '09506000134352', batch: 'BATCH-1', mfd: '2026-11-01', expiry: '2027-11-01' }],
  };
}

async function getPallets() {
  const response = await GET(new Request('http://localhost/api/shipments/pallets'));
  return { response, body: await response.json() };
}

describe('shipment pallet eligibility', () => {
  beforeEach(() => {
    mocks.rows = completePalletRows();
    mocks.selects = {};
  });

  it('allows a complete pallet with one SKU Master identity and nullable legacy SKU IDs', async () => {
    const { response, body } = await getPallets();
    expect(response.status).toBe(200);
    expect(body.data.items[0]).toMatchObject({
      complete: true,
      counts: { cartons: 1, boxes: 1, units: 1 },
      product: { sku_id: null, unit_sku_master_id: 'master-1' },
    });
    expect(mocks.selects.pallets).toContain('unit_sku_master_id');
    expect(mocks.selects.labels_units).toContain('mfd');
  });

  it('rejects a pallet whose hierarchy contains different SKU Master identities', async () => {
    mocks.rows.boxes[0].unit_sku_master_id = 'master-2';
    const { body } = await getPallets();
    expect(body.data.items[0].complete).toBe(false);
    expect(body.data.items[0].reasons).toContain('Contains mixed SKU, GTIN, batch, or expiry data.');
  });

  it('rejects unlinked product records', async () => {
    mocks.rows.cartons[0].unit_sku_master_id = null;
    const { body } = await getPallets();
    expect(body.data.items[0].complete).toBe(false);
    expect(body.data.items[0].reasons).toContain('Contains unlinked SKU or product records.');
  });

  it('uses full hierarchy validation and rejects a carton without boxes', async () => {
    mocks.rows.boxes = [];
    mocks.rows.labels_units = [];
    const { body } = await getPallets();
    expect(body.data.items[0].complete).toBe(false);
    expect(body.data.items[0].reasons).toContain('A carton has no box.');
  });
});
