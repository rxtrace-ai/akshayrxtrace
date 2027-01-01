import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  dispatchAllowed: false,
  context: {} as any,
  shipment: {} as any,
  queries: 0,
  transitions: 0,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1ScanContext: async () => ({ context: state.context }),
  hasPermission: (_context: any, permission: string) => permission === 'shipment.receive' || (permission === 'shipment.dispatch' && state.dispatchAllowed),
  canUsePlant: async (_context: any, plantId: string) => plantId === 'plant-1',
  canUseLine: async (_context: any, plantId: string, lineId: string) => plantId === 'plant-1' && lineId === 'line-1',
}));
vi.mock('@/lib/traceability/shipment', () => ({
  shippingEvent: () => ({}),
  receivingEvent: () => ({}),
}));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      state.queries++;
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: state.shipment, error: null }),
      };
      return builder;
    },
    rpc: async () => { state.transitions++; return { data: { status: 'dispatched' }, error: null }; },
  }),
}));

import { POST } from './[shipmentId]/[transition]/route';

const params = { params: Promise.resolve({ shipmentId: 'shipment-1', transition: 'dispatch' }) };
function request(scanned: string[]) {
  return new Request('https://example.test/api/shipments/shipment-1/dispatch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: 'confirm-1', scanned_pallet_ssccs: scanned }),
  });
}

describe('handset shipment transition guard', () => {
  beforeEach(() => {
    state.dispatchAllowed = false;
    state.context = { companyId: 'company-1', userId: 'handset-1', handsetId: 'handset-1', handsetPlantId: 'plant-1', handsetLineId: 'line-1' };
    state.shipment = { id: 'shipment-1', company_id: 'company-1', plant_id: 'plant-1', production_line_id: 'line-1', shipment_number: 'RX-20270101-000001', status: 'draft', shipment_pallets: [{ pallets: { sscc: '000345312000000001' } }] };
    state.queries = 0;
    state.transitions = 0;
  });

  it('denies dispatch without admin-assigned handset permission', async () => {
    expect((await POST(request(['000345312000000001']), params)).status).toBe(403);
    expect(state.queries).toBe(0);
    expect(state.transitions).toBe(0);
  });

  it('denies a shipment outside the assigned production line', async () => {
    state.dispatchAllowed = true;
    state.shipment.production_line_id = 'line-2';
    expect((await POST(request(['000345312000000001']), params)).status).toBe(403);
    expect(state.transitions).toBe(0);
  });

  it('requires every original pallet to reconcile before confirmation', async () => {
    state.dispatchAllowed = true;
    expect((await POST(request([]), params)).status).toBe(409);
    expect(state.transitions).toBe(0);
  });
});
