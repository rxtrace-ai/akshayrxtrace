import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  admin: true,
  canUseLine: true,
  rpcError: null as null | { message: string },
  rpcCalls: [] as Array<{ name: string; args: any }>,
  auditCalls: [] as any[],
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'actor-1', companyId: 'company-1', isOwner: state.admin, seatRole: state.admin ? null : 'operator' }, response: null }),
  hasPermission: () => state.admin,
  canUseLine: async () => state.canUseLine,
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    rpc: async (name: string, args: any) => {
      state.rpcCalls.push({ name, args });
      return state.rpcError ? { data: null, error: state.rpcError } : { data: { linked_count: 5, duplicate: false }, error: null };
    },
  }),
}));

vi.mock('@/lib/audit', () => ({ writeAuditLog: async (input: any) => { state.auditCalls.push(input); } }));

const sessionId = '00000000-0000-4000-8000-000000000104';

async function post() {
  const { POST } = await import('./route');
  return POST(new Request(`http://localhost/api/erp/imports/${sessionId}/link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plant_id: 'plant-1', production_line_id: 'line-1' }),
  }), { params: Promise.resolve({ sessionId }) });
}

describe('POST /api/erp/imports/[sessionId]/link', () => {
  beforeEach(() => {
    state.admin = true;
    state.canUseLine = true;
    state.rpcError = null;
    state.rpcCalls = [];
    state.auditCalls = [];
  });

  it('requires Company Admin permission and an authorized production line', async () => {
    state.admin = false;
    expect((await post()).status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);

    state.admin = true;
    state.canUseLine = false;
    expect((await post()).status).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('links only the company-scoped verified session and writes an audit record', async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, session_id: sessionId, linked_count: 5 });
    expect(state.rpcCalls).toEqual([{
      name: 'phase_link_verified_legacy_erp_import',
      args: { p_company_id: 'company-1', p_session_id: sessionId, p_plant_id: 'plant-1', p_production_line_id: 'line-1', p_actor_id: 'actor-1' },
    }]);
    expect(state.auditCalls[0]).toMatchObject({ companyId: 'company-1', actor: 'actor-1', action: 'ERP_IMPORTED_LABELS_LINKED', status: 'success', integrationSystem: 'ERP' });
  });

  it('returns a conflict when the session has no verified accepted serial evidence', async () => {
    state.rpcError = { message: 'IMPORT_SESSION_HAS_NO_ACCEPTED_SERIAL_EVIDENCE' };
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'This session does not record accepted serial identifiers.' });
    expect(state.auditCalls).toHaveLength(0);
  });
});
