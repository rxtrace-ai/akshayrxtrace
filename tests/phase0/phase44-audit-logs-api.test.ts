import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'line_supervisor',
  canView: true,
  rows: [] as any[],
  count: 0,
  queryError: null as any,
  calls: [] as any[],
  denied: [] as any[],
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'actor-a', companyId: 'company-a', isOwner: false, seatRole: state.role } }),
  getAccessiblePlantLineIds: async () => ({ plantIds: ['plant-a'], lineIds: ['line-a'] }),
  getCurrentUserRole: () => state.role,
  hasPermission: (_context: unknown, permission: string) => state.canView && permission === 'audit.view',
}));

vi.mock('@/lib/audit', () => ({ recordPermissionDenied: async (...args: unknown[]) => { state.denied.push(args); } }));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      state.calls.push(['from', table]);
      const query: any = {
        select: (...args: unknown[]) => { state.calls.push(['select', ...args]); return query; },
        eq: (field: string, value: unknown) => { state.calls.push(['eq', field, value]); return query; },
        in: (field: string, value: unknown[]) => { state.calls.push(['in', field, value]); return query; },
        gte: (field: string, value: unknown) => { state.calls.push(['gte', field, value]); return query; },
        lte: (field: string, value: unknown) => { state.calls.push(['lte', field, value]); return query; },
        order: (field: string, options: unknown) => { state.calls.push(['order', field, options]); return query; },
        range: async (from: number, to: number) => {
          state.calls.push(['range', from, to]);
          return { data: state.rows, count: state.count, error: state.queryError };
        },
      };
      return query;
    },
  }),
}));

import { GET } from '../../app/api/audit/logs/route';

beforeEach(() => {
  state.role = 'line_supervisor';
  state.canView = true;
  state.rows = [{
    id: 'event-1', company_id: 'company-a', actor: 'actor-a', actor_user_id: 'actor-a', actor_role: 'line_supervisor',
    action: 'shipment.received', status: 'failed', plant_id: 'plant-a', production_line_id: 'line-a',
    resource_type: 'shipments', resource_id: 'SHP-44', request_id: 'request-44', created_at: '2026-12-20T12:00:00.000Z',
  }];
  state.count = 21;
  state.queryError = null;
  state.calls = [];
  state.denied = [];
});

describe('audit log pagination and filters', () => {
  it('applies date, actor, role, action, status, request, and assigned scope filters with server pagination', async () => {
    const response = await GET(new Request('http://localhost/api/audit/logs?page=3&page_size=10&sort=asc&from=2026-12-01&to=2026-12-29&user_id=12345678-1234-4234-8234-123456789abc&role=line_supervisor&action=shipment.received&resource_type=shipments&status=failed&request_id=request-44&plant_id=plant-a&line_id=line-a'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ page: 3, page_size: 10, total: 21, total_pages: 3, items: [{ id: 'event-1' }] });
    expect(state.calls).toContainEqual(['eq', 'company_id', 'company-a']);
    expect(state.calls).toContainEqual(['gte', 'created_at', '2026-12-01T00:00:00.000Z']);
    expect(state.calls).toContainEqual(['eq', 'actor_user_id', '12345678-1234-4234-8234-123456789abc']);
    expect(state.calls).toContainEqual(['eq', 'actor_role', 'line_supervisor']);
    expect(state.calls).toContainEqual(['eq', 'action', 'shipment.received']);
    expect(state.calls).toContainEqual(['eq', 'status', 'failed']);
    expect(state.calls).toContainEqual(['eq', 'request_id', 'request-44']);
    expect(state.calls).toContainEqual(['eq', 'plant_id', 'plant-a']);
    expect(state.calls).toContainEqual(['eq', 'production_line_id', 'line-a']);
    expect(state.calls).toContainEqual(['range', 20, 29]);
  });

  it('records denied audit access and returns a friendly permission response', async () => {
    state.canView = false;
    const response = await GET(new Request('http://localhost/api/audit/logs'));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toBe('Your role cannot view audit history.');
    expect(state.denied).toHaveLength(1);
    expect(state.calls).toHaveLength(0);
  });

  it('rejects report windows longer than ninety days before querying activity', async () => {
    const response = await GET(new Request('http://localhost/api/audit/logs?from=2026-01-01&to=2026-12-29'));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/90 days or less/);
    expect(state.calls).toHaveLength(0);
  });

  it('blocks cross-company and inaccessible plant filters', async () => {
    const company = await GET(new Request('http://localhost/api/audit/logs?company_id=company-b'));
    const plant = await GET(new Request('http://localhost/api/audit/logs?plant_id=plant-b'));

    expect(company.status).toBe(403);
    expect(plant.status).toBe(403);
    expect(state.calls.filter((call) => call[0] === 'from')).toHaveLength(0);
  });

  it('hides raw database errors from the browser', async () => {
    state.queryError = { message: 'internal SQL error with secret details' };
    const response = await GET(new Request('http://localhost/api/audit/logs'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe('Unable to load activity right now. Please retry.');
    expect(JSON.stringify(body)).not.toContain('secret details');
  });
});
