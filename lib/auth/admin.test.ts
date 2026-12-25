import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), getUser: vi.fn(), metadataRead: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.query }) }) }),
  auth: { admin: { getUserById: mocks.metadataRead } },
}) }));
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: async () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
import { getAdminRole, isAdmin, requireAdminRole } from './admin';

describe('protected admin membership', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.getUser.mockResolvedValue({ data: { user: { id: 'u', user_metadata: { is_admin: true } } } }); });
  it('denies editable metadata without membership', async () => {
    mocks.query.mockResolvedValue({ data: null, error: null });
    expect(await isAdmin('u')).toBe(false);
    expect((await requireAdminRole(['super_admin'])).error?.status).toBe(403);
    expect(mocks.metadataRead).not.toHaveBeenCalled();
  });
  it('allows only recognized protected roles', async () => {
    mocks.query.mockResolvedValue({ data: { user_id: 'u', role: 'superadmin' }, error: null });
    expect(await getAdminRole('u')).toBe('super_admin');
    mocks.query.mockResolvedValue({ data: { user_id: 'u', role: 'anything' }, error: null });
    expect(await isAdmin('u')).toBe(false);
  });
  it('denies inactive members and wrong identities', async () => {
    mocks.query.mockResolvedValue({ data: { user_id: 'u', role: 'super_admin', is_active: false } });
    expect(await isAdmin('u')).toBe(false);
    mocks.query.mockResolvedValue({ data: { user_id: 'other', role: 'super_admin' } });
    expect(await isAdmin('u')).toBe(false);
  });
  it('uses the legacy schema fallback only for missing is_active', async () => {
    mocks.query.mockResolvedValueOnce({ error: { code: '42703', message: 'column is_active does not exist' } })
      .mockResolvedValueOnce({ data: { user_id: 'u', role: 'billing_admin' } });
    expect(await getAdminRole('u')).toBe('billing_admin');
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });
  it('fails closed on database errors without a permissive fallback', async () => {
    mocks.query.mockResolvedValue({ error: { code: '42501', message: 'permission denied' } });
    expect(await getAdminRole('u')).toBeNull();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});
