import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  admin: true,
  rpcError: null as null | { message: string },
  rpcCalls: [] as any[],
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'actor-1', companyId: 'company-1', isOwner: state.admin, seatRole: state.admin ? null : 'plant_manager' }, response: null }),
  hasPermission: () => state.admin,
}));
vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({ rpc: async (name: string, args: any) => { state.rpcCalls.push({ name, args }); return state.rpcError ? { data: null, error: state.rpcError } : { data: { session_id: args.p_session_id, archived: args.p_action === 'archive' }, error: null }; } }),
}));

const sessionId = '00000000-0000-4000-8000-000000000104';
async function post(action: string) {
  const { POST } = await import('./route');
  return POST(new Request(`http://localhost/api/erp/imports/${sessionId}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }), { params: Promise.resolve({ sessionId }) });
}

describe('POST /api/erp/imports/[sessionId]/archive', () => {
  beforeEach(() => { state.admin = true; state.rpcError = null; state.rpcCalls = []; });

  it('restricts archive and restore to the company admin', async () => {
    state.admin = false;
    expect((await post('archive')).status).toBe(403);
    expect((await post('restore')).status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('calls the tenant-scoped archive state RPC for archive and restore actions', async () => {
    expect((await post('archive')).status).toBe(200);
    expect((await post('restore')).status).toBe(200);
    expect(state.rpcCalls).toEqual([
      { name: 'phase_set_erp_import_archive_state', args: { p_company_id: 'company-1', p_session_id: sessionId, p_action: 'archive', p_actor_id: 'actor-1' } },
      { name: 'phase_set_erp_import_archive_state', args: { p_company_id: 'company-1', p_session_id: sessionId, p_action: 'restore', p_actor_id: 'actor-1' } },
    ]);
  });

  it('keeps the archive operation blocked until all accepted units are assigned', async () => {
    state.rpcError = { message: 'IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS' };
    const response = await post('archive');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'Every accepted unit must be assigned to a shipment before archiving.' });
  });
});
