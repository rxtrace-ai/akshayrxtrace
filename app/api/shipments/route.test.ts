import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rows: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; columns: string; filters: Array<[string, ...unknown[]]> }>,
  rpcArgs: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const query = { columns: '', filters: [] as Array<[string, ...unknown[]]> };
      const builder: any = {
        select: (columns: string) => { query.columns = columns; return builder; },
        eq: (...args: unknown[]) => { query.filters.push(['eq', ...args]); return builder; },
        in: (...args: unknown[]) => { query.filters.push(['in', ...args]); return builder; },
        is: (...args: unknown[]) => { query.filters.push(['is', ...args]); return builder; },
        range: (...args: unknown[]) => { query.filters.push(['range', ...args]); return builder; },
        order: (...args: unknown[]) => { query.filters.push(['order', ...args]); return builder; },
        limit: (...args: unknown[]) => { query.filters.push(['limit', ...args]); return builder; },
        maybeSingle: async () => ({ data: (mocks.rows[table] || [])[0] || null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
          mocks.selects.push({ table, columns: query.columns, filters: [...query.filters] });
          const allowedBatchColumns = new Set(['id', 'company_id', 'plant_id', 'production_line_id', 'sku_code_snapshot', 'gtin_snapshot', 'product_batch_snapshot']);
          const selected = query.columns.split(',').map((column) => column.trim());
          const unknownBatchColumn = table === 'code_generation_batches' && selected.find((column) => !allowedBatchColumns.has(column));
          const result = unknownBatchColumn
            ? { data: null, error: { message: `column code_generation_batches.${unknownBatchColumn} does not exist` } }
            : { data: mocks.rows[table] || [], error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
    rpc: async (_name: string, args: Record<string, unknown>) => {
      mocks.rpcArgs = args;
      return { data: { duplicate: false, shipment: { id: 'shipment-1', status: 'draft', content_snapshot: args.p_content_snapshot } }, error: null };
    },
  }),
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: vi.fn(async () => ({ context: { companyId: 'company-1', userId: 'user-1', seatRole: 'company_admin', isOwner: false }, response: null })),
  hasPermission: () => true,
  canUsePlant: vi.fn(async () => true),
  canUseLine: vi.fn(async () => true),
  canAccessGenerationBatch: vi.fn(async () => true),
}));

vi.mock('@/lib/phase1/operationalContext', () => ({
  resolveOperationalContext: vi.fn(async () => ({ operationalContext: { plantId: 'plant-1', lineId: 'line-1' }, response: null })),
}));

import { POST } from './route';

function productionSchemaRows() {
  const masterId = 'master-1';
  return {
    shipments: [],
    pallets: [{ id: 'pallet-1', sscc: 'pallet-sscc', sku_id: null, unit_sku_master_id: masterId, generation_batch_id: 'generation-batch-1' }],
    code_generation_batches: [{ id: 'generation-batch-1', company_id: 'company-1', plant_id: 'plant-1', production_line_id: 'line-1', sku_code_snapshot: 'SKU-MASTER-001', gtin_snapshot: '09506000134352', product_batch_snapshot: 'BATCH-1' }],
    shipment_pallets: [],
    cartons: [{ id: 'carton-1', sscc: 'carton-sscc', pallet_id: 'pallet-1', sku_id: null, unit_sku_master_id: masterId }],
    boxes: [{ id: 'box-1', sscc: 'box-sscc', carton_id: 'carton-1', sku_id: null, unit_sku_master_id: masterId }],
    labels_units: [{ id: 'unit-1', box_id: 'box-1', sku_id: null, unit_sku_master_id: masterId, gtin: '09506000134352', batch: 'BATCH-1', mfd: '2026-11-01', expiry: '2027-11-01' }],
    unit_sku_master: [{ id: masterId, company_id: 'company-1', sku_code: 'SKU-MASTER-001' }],
    companies: [{ company_name: 'RxTrace Demo' }],
    plants: [{ name: 'Origin Plant', street_address: '1 Example Road', city_state: 'Test City' }],
    plant_production_lines: [{ name: 'Line 1' }],
  };
}

async function createShipment() {
  const response = await POST(new Request('http://localhost/api/shipments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'request-1', destination_name: 'Receiver', destination_address: '2 Destination Road', plant_id: 'plant-1', production_line_id: 'line-1', pallet_ids: ['pallet-1'] }),
  }));
  return { response, body: await response.json() };
}

describe('shipment creation SKU snapshot', () => {
  beforeEach(() => {
    mocks.rows = productionSchemaRows();
    mocks.selects = [];
    mocks.rpcArgs = null;
  });

  it('creates a Master-only shipment snapshot when legacy sku_id is null', async () => {
    const { response, body } = await createShipment();

    expect(response.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.content_snapshot.skuBatches).toEqual([expect.objectContaining({
      skuId: null,
      skuCode: 'SKU-MASTER-001',
      skuName: 'SKU-MASTER-001',
      gtin: '09506000134352',
      batch: 'BATCH-1',
      units: 1,
    })]);
    expect(mocks.rpcArgs?.p_content_snapshot).toEqual(body.data.content_snapshot);

    const masterQuery = mocks.selects.find((query) => query.table === 'unit_sku_master');
    expect(masterQuery?.columns).toBe('id,sku_code');
    expect(masterQuery?.filters).toContainEqual(['eq', 'company_id', 'company-1']);
  });

  it('selects only columns present in the production code_generation_batches schema', async () => {
    const { response } = await createShipment();

    expect(response.status).toBe(201);
    const batchSnapshotQuery = mocks.selects.find((query) => query.table === 'code_generation_batches' && query.columns.includes('sku_code_snapshot'));
    expect(batchSnapshotQuery?.columns).toBe('id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot');
    expect(batchSnapshotQuery?.columns).not.toContain('sku_name_snapshot');
    expect(batchSnapshotQuery?.filters).toContainEqual(['eq', 'company_id', 'company-1']);
  });
});
