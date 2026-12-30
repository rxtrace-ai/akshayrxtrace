import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ rows: [] as any[], count: 0, role: 'company_admin', calls: [] as any[], auditCalls: [] as any[] }));

vi.mock('@/lib/phase1/auth', () => ({
  getAccessiblePlantLineIds: async () => ({ plantIds: ['plant-a'], lineIds: ['line-a'] }),
  getCurrentUserRole: () => state.role,
  hasPermission: (_context: unknown, permission: string) => permission === 'export.reports' || (permission === 'audit.view' && ['company_admin', 'auditor'].includes(state.role)),
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Array<[string, ...unknown[]]> = [];
      const query: any = {
        select: (...args: unknown[]) => { state.calls.push(['select', ...args]); return query; },
        eq: (field: string, value: unknown) => { filters.push(['eq', field, value]); state.calls.push(['eq', field, value]); return query; },
        gte: (field: string, value: unknown) => { filters.push(['gte', field, value]); state.calls.push(['gte', field, value]); return query; },
        lte: (field: string, value: unknown) => { filters.push(['lte', field, value]); state.calls.push(['lte', field, value]); return query; },
        in: (field: string, value: unknown[]) => { filters.push(['in', field, value]); state.calls.push(['in', field, value]); return query; },
        ilike: (field: string, value: unknown) => { filters.push(['ilike', field, value]); state.calls.push(['ilike', field, value]); return query; },
        or: (value: string) => { filters.push(['or', value]); state.calls.push(['or', value]); return query; },
        order: () => query,
        maybeSingle: async () => ({ data: null, error: null }),
        range: async () => ({ data: state.rows.slice(0, 5000), count: state.count, error: null }),
      };
      state.calls.push(['from', table]);
      return query;
    },
  }),
}));

vi.mock('@/lib/audit', () => ({
  recordPermissionDenied: vi.fn(),
  writeAuditEvent: async (input: any) => { state.auditCalls.push(input); },
}));

vi.mock('pdfkit', () => ({
  default: class FakePdfDocument {
    y = 0;
    body = '';
    handlers: Record<string, (value?: Uint8Array) => void> = {};
    on(event: string, handler: (value?: Uint8Array) => void) { this.handlers[event] = handler; return this; }
    fontSize() { return this; }
    text(value: string) { this.body += `${value}\n`; return this; }
    moveDown() { return this; }
    addPage() { return this; }
    end() { this.handlers.data?.(new TextEncoder().encode(`%PDF-1.4 phase44\n${this.body}`)); this.handlers.end?.(); }
  },
}));

import { handleReportExport } from '@/lib/phase44/export';
import { csvCell } from '@/lib/phase44/reporting';

const context = { userId: 'actor-a', companyId: 'company-a', isOwner: true, seatRole: null };
const row = {
  id: 'event-1', company_id: 'company-a', actor: 'actor-a', actor_user_id: 'actor-a', actor_role: 'company_admin',
  action: 'shipment.created', status: 'success', plant_id: 'plant-a', production_line_id: 'line-a',
  resource_type: 'shipments', resource_id: 'SHP-1', request_id: 'req-1', previous_state: null,
  new_state: { status: 'draft' }, error_reason: null, metadata: { sku: 'RX-1', api_token: 'hidden' },
  device_metadata: {}, created_at: '2026-12-29T00:00:00.000Z',
};

beforeEach(() => {
  state.role = 'company_admin';
  state.rows = [row];
  state.count = 1;
  state.calls = [];
  state.auditCalls = [];
});

describe('Phase 4.4 report exports', () => {
  it('generates CSV with scope, request, row count, checksum, and sanitized audit rows', async () => {
    const response = await handleReportExport(new Request('http://localhost/api/reports/export?report=shipments&format=csv&from=2026-12-01&to=2026-12-29&user_id=12345678-1234-4234-8234-123456789abc&role=auditor&action=shipment.created&resource_type=shipments&status=success&request_id=request-44&q=SHIP-44&plant_id=plant-a&line_id=line-a'), context);
    const content = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(response.headers.get('x-report-id')).toBeTruthy();
    expect(response.headers.get('x-report-checksum')).toMatch(/^[a-f0-9]{64}$/);
    expect(content).toContain('report_metadata');
    expect(content).toContain('company-a');
    expect(content).toContain('shipment.created');
    expect(content).toContain('""user_id"":""12345678-1234-4234-8234-123456789abc""');
    expect(content).toContain('""role"":""auditor""');
    expect(content).toContain('""plant_id"":""plant-a""');
    expect(content).not.toContain('hidden');
    expect(response.headers.get('x-report-row-count')).toBe('1');
    expect(state.auditCalls).toHaveLength(1);
    expect(state.auditCalls[0]).toMatchObject({
      action: 'report.exported', result: 'success', resourceType: 'report_export', requestId: expect.any(String),
      newState: { report: 'shipments', format: 'csv', row_count: 1 },
    });
  });

  it('generates a PDF and includes an equivalent report checksum header', async () => {
    const response = await handleReportExport(new Request('http://localhost/api/reports/export?report=epcis&format=pdf'), context);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('x-report-checksum')).toMatch(/^[a-f0-9]{64}$/);
    const pdf = new TextDecoder().decode(await response.arrayBuffer());
    expect(pdf).toContain('%PDF-1.4');
    expect(pdf).toContain('"report":"epcis"');
    expect(state.auditCalls[0]).toMatchObject({ action: 'report.exported', newState: { format: 'pdf' } });
    expect(state.calls).toContainEqual(['ilike', 'action', 'regulatory.export.epcis%']);
  });

  it('includes aggregation history and current ERP import action names', async () => {
    await handleReportExport(new Request('http://localhost/api/reports/export?report=aggregation&format=csv'), context);
    expect(state.calls).toContainEqual(['or', 'resource_type.eq.aggregation_sessions,resource_type.eq.aggregation_scan_events,resource_type.eq.aggregation_session_events,action.ilike.aggregation.%']);
    state.calls = [];
    await handleReportExport(new Request('http://localhost/api/reports/export?report=erp&format=csv'), context);
    expect(state.calls).toContainEqual(['or', 'action.in.(ERP_UNIT_INGEST,ERP_SSCC_INGEST,erp.import.completed,erp.import.failed),action.ilike.erp.import.unit.%,action.ilike.erp.import.sscc.%']);
  });

  it('scopes plant and line report exports to the caller assignments', async () => {
    state.role = 'line_supervisor';
    const response = await handleReportExport(new Request('http://localhost/api/reports/export?report=production&format=csv'), { ...context, isOwner: false, seatRole: 'line_supervisor' });
    expect(response.status).toBe(200);
    expect(state.calls).toContainEqual(['in', 'production_line_id', ['line-a']]);
    expect(state.calls).toContainEqual(['eq', 'company_id', 'company-a']);
    state.calls = [];
    const inaccessible = await handleReportExport(new Request('http://localhost/api/reports/export?report=production&plant_id=plant-b'), { ...context, isOwner: false, seatRole: 'line_supervisor' });
    expect(inaccessible.status).toBe(403);
    expect(state.calls).toHaveLength(0);
  });

  it('bounds large exports and prevents CSV formula injection', async () => {
    state.count = 5001;
    const response = await handleReportExport(new Request('http://localhost/api/reports/export?report=audit&format=csv'), context);
    const body = await response.json();
    expect(response.status).toBe(413);
    expect(body.error).toMatch(/5,000 rows/);
    expect(csvCell('=HYPERLINK("bad")')).toBe('"\'=HYPERLINK(""bad"")"');
  });
});
