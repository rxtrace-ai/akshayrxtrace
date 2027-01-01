import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  row: null as any,
  failReceiptWrite: false,
  transitionRequests: [] as Array<{ request_id: string; scanned_pallet_ssccs: string[] }>,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1ScanContext: async () => ({ context: { companyId: 'company-1', userId: 'handset-1', handsetId: 'handset-1' } }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table !== 'offline_sync_events') throw new Error(`Unexpected table ${table}`);
      let inserted: any = null;
      let update: any = null;
      const query: any = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: state.row }),
        insert: (data: any) => { inserted = { ...data }; state.row = inserted; return query; },
        single: async () => ({ data: inserted, error: null }),
        update: (data: any) => { update = data; return query; },
        then: (resolve: any) => {
          if (state.failReceiptWrite) return resolve({ error: { message: 'Interrupted receipt' } });
          state.row = { ...state.row, ...update };
          return resolve({ error: null });
        },
      };
      return query;
    },
  }),
}));
vi.mock('@/app/api/aggregation/sessions/[sessionId]/scans/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/aggregation/sessions/[sessionId]/complete/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/aggregation/sessions/[sessionId]/state/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/shipments/[shipmentId]/[transition]/route', () => ({
  POST: async (request: Request) => {
    const body = await request.json();
    state.transitionRequests.push(body);
    return Response.json({ success: true, status: 'dispatched' });
  },
}));

import { POST } from './route';

const event = {
  event_id: 'shipment:stable-1', type: 'shipment_transition', entity_id: 'shipment-1',
  plant_id: 'plant-1', device_id: 'device-1', occurred_at: '2027-01-01T00:00:00.000Z',
  payload: { shipment_id: 'shipment-1', transition: 'dispatch', scanned_pallet_ssccs: ['000345312000000001'] },
};
function request(payload = event) {
  return new Request('https://rxtrace.test/api/offline/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [payload] }) });
}

describe('shipment offline sync event identity', () => {
  beforeEach(() => { state.row = null; state.failReceiptWrite = false; state.transitionRequests = []; });

  it('returns the stored receipt for an exact duplicate without transitioning twice', async () => {
    const first = await (await POST(request())).json();
    const duplicate = await (await POST(request())).json();
    expect(first.items[0].status).toBe('synced');
    expect(duplicate.items[0]).toMatchObject({ status: 'synced', duplicate: true });
    expect(state.transitionRequests).toEqual([{ request_id: event.event_id, scanned_pallet_ssccs: event.payload.scanned_pallet_ssccs }]);
  });

  it('uses the same request ID after an interrupted receipt write', async () => {
    state.failReceiptWrite = true;
    const first = await (await POST(request())).json();
    expect(first.items[0].status).toBe('failed');
    state.failReceiptWrite = false;
    const retried = await (await POST(request())).json();
    expect(retried.items[0].status).toBe('synced');
    expect(state.transitionRequests.map(item => item.request_id)).toEqual([event.event_id, event.event_id]);
  });

  it('rejects a changed payload under an existing event ID', async () => {
    await POST(request());
    const changed = { ...event, payload: { ...event.payload, scanned_pallet_ssccs: ['000345312000000002'] } };
    const result = await (await POST(request(changed))).json();
    expect(result.items[0].status).toBe('conflict');
    expect(state.transitionRequests).toHaveLength(1);
  });
});
