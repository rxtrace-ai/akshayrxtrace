import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ table: '', insert: vi.fn(), error: null as any }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({ from: (table: string) => { state.table = table; return { insert: state.insert }; } }) }));

import { recordPermissionDenied, writeAuditEvent } from './audit';

const context = { companyId: '00000000-0000-4000-8000-000000000901', userId: '00000000-0000-4000-8000-000000000903', isOwner: false, seatRole: 'line_supervisor' };

beforeEach(() => { state.insert.mockReset().mockResolvedValue({ error: null }); });

describe('structured Phase 4.4 audit events', () => {
  it('writes permission denials with actor, role, request, and safe device metadata', async () => {
    const request = new Request('https://example.test/api/shipments', { headers: { 'x-request-id': 'req-safe-1', 'x-forwarded-for': '192.0.2.5, 10.0.0.2', 'x-device-id': 'handset-1', 'user-agent': 'RxTrace test' } });
    await recordPermissionDenied(context, 'shipment.dispatch', request);
    expect(state.table).toBe('phase44_audit_events');
    expect(state.insert).toHaveBeenCalledWith(expect.objectContaining({
      company_id: context.companyId, actor_user_id: context.userId, actor_role: 'line_supervisor',
      action: 'permission.denied', status: 'failed', resource_type: 'permission', resource_id: 'shipment.dispatch',
      request_id: 'req-safe-1', error_reason: 'The actor role does not grant this permission.',
      device_metadata: { user_agent: 'RxTrace test', device_id: 'handset-1', ip_address: '192.0.2.5' },
    }));
  });

  it('uses safe errors when a structured audit insert fails', async () => {
    state.insert.mockResolvedValueOnce({ error: { message: 'raw database details must not escape' } });
    await expect(writeAuditEvent({ context, action: 'test.failed', result: 'failed' })).rejects.toThrow('Audit event could not be recorded.');
  });
});
