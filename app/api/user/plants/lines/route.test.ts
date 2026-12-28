import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  permission: true,
  plantStatus: 'active' as string | null,
  plantCompanyId: 'company-1',
  usePlant: true,
  useLine: true,
  duplicate: false,
  inserted: null as any,
  updated: null as any,
  existing: { id: 'line-1', plant_id: 'plant-1' } as any,
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'user-1', companyId: 'company-1', isOwner: true, seatRole: 'company_admin' } }),
  canUsePlant: async () => state.usePlant,
  hasPermission: () => state.permission,
  canUseLine: async () => state.useLine,
  normalizeEnterpriseRole: () => 'company_admin',
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'plants') {
        const filters: Record<string, string> = {};
        const query: any = {
          select: () => query,
          eq: (key: string, value: string) => { filters[key] = value; return query; },
          maybeSingle: async () => ({
            data: state.plantStatus && filters.company_id === state.plantCompanyId && filters.id === 'plant-1' ? { id: 'plant-1', status: state.plantStatus } : null,
            error: null,
          }),
        };
        return query;
      }
      if (table !== 'plant_production_lines') throw new Error(`Unexpected table: ${table}`);
      let pendingInsert: any;
      let pendingUpdate: any;
      const filters: Record<string, string> = {};
      const query: any = {
        select: () => query,
        insert: (value: any) => { pendingInsert = value; return query; },
        update: (value: any) => { pendingUpdate = value; return query; },
        eq: (key: string, value: string) => { filters[key] = value; return query; },
        single: async () => {
          if (state.duplicate) return { data: null, error: { code: '23505' } };
          state.inserted = { id: 'line-2', ...pendingInsert };
          return { data: state.inserted, error: null };
        },
        maybeSingle: async () => {
          if (!state.existing || filters.company_id !== 'company-1' || filters.id !== state.existing.id) return { data: null, error: null };
          if (pendingUpdate) {
            state.updated = { ...state.existing, ...pendingUpdate };
            return { data: state.updated, error: null };
          }
          return { data: state.existing, error: null };
        },
      };
      return query;
    },
  }),
}));

const request = (body: unknown) => new Request('http://localhost/api/user/plants/lines', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('Plant production-line API', () => {
  beforeEach(() => {
    state.permission = true;
    state.plantStatus = 'active';
    state.plantCompanyId = 'company-1';
    state.usePlant = true;
    state.useLine = true;
    state.duplicate = false;
    state.inserted = null;
    state.updated = null;
    state.existing = { id: 'line-1', plant_id: 'plant-1' };
  });

  it('creates a line using authenticated company context and the selected plant', async () => {
    const { POST } = await import('./route');
    const response = await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1', description: 'Primary line', is_active: true }));
    expect(response.status).toBe(201);
    expect(state.inserted).toMatchObject({ company_id: 'company-1', plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1', description: 'Primary line', is_active: true });
  });

  it('rejects missing line names and codes', async () => {
    const { POST } = await import('./route');
    expect((await POST(request({ plant_id: 'plant-1', line_code: 'PK-1' }))).status).toBe(400);
    expect((await POST(request({ plant_id: 'plant-1', name: 'Packing' }))).status).toBe(400);
    expect(state.inserted).toBeNull();
  });

  it('reports duplicate line codes clearly', async () => {
    state.duplicate = true;
    const { POST } = await import('./route');
    const response = await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1' }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/already used/i);
  });

  it('rejects a plant owned by another company and an inactive plant', async () => {
    const { POST } = await import('./route');
    state.plantCompanyId = 'company-foreign';
    expect((await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1' }))).status).toBe(404);
    state.plantCompanyId = 'company-1';
    state.plantStatus = 'deactivated';
    expect((await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1' }))).status).toBe(409);
  });

  it('rejects users without line-management permission or plant access', async () => {
    const { POST } = await import('./route');
    state.permission = false;
    expect((await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1' }))).status).toBe(403);
    state.permission = true;
    state.usePlant = false;
    expect((await POST(request({ plant_id: 'plant-1', name: 'Packing', line_code: 'PK-1' }))).status).toBe(403);
  });

  it('edits line details and toggles active status through PATCH', async () => {
    const { PATCH } = await import('./route');
    const edit = await PATCH(new Request('http://localhost/api/user/plants/lines', { method: 'PATCH', body: JSON.stringify({ id: 'line-1', name: 'Updated Packing', line_code: 'PK-2', description: 'Updated' }) }));
    expect(edit.status).toBe(200);
    expect(state.updated).toMatchObject({ name: 'Updated Packing', line_code: 'PK-2', description: 'Updated' });
    const toggle = await PATCH(new Request('http://localhost/api/user/plants/lines', { method: 'PATCH', body: JSON.stringify({ id: 'line-1', is_active: false }) }));
    expect(toggle.status).toBe(200);
    expect(state.updated.is_active).toBe(false);
  });
});
