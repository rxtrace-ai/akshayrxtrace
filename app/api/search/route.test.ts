import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ company: '', query: vi.fn() }));
vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => mocks.company
    ? { context: { userId: 'owner-a', companyId: mocks.company, isOwner: true, seatRole: null } }
    : { response: Response.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in to continue.' } }, { status: 401 }) },
  hasPermission: () => true,
  canAccessTraceCode: async () => true,
}));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => ({ from: () => { throw new Error('Supabase detail fixture unavailable'); } }) }));
vi.mock('pg', () => ({ Pool: class { query = mocks.query; } }));

const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
let db: PGlite;
let GET: (req: Request) => Promise<Response>;
let previousPool: unknown;

beforeAll(async () => {
  // Execute the route's actual SQL against synthetic local PostgreSQL data.
  // No network connection is opened by the mocked Pool.
  vi.stubEnv('DATABASE_URL', 'postgresql://fixture:fixture@localhost/fixture');
  previousPool = (globalThis as any)._rxtrace_pool;
  delete (globalThis as any)._rxtrace_pool;
  db = new PGlite();
  await db.exec(`
    CREATE TABLE pallets(id uuid PRIMARY KEY, company_id uuid, sscc text);
    CREATE TABLE cartons(id uuid PRIMARY KEY, company_id uuid, code text, sscc text, pallet_id uuid);
    CREATE TABLE boxes(id uuid PRIMARY KEY, company_id uuid, code text, sscc text, carton_id uuid, pallet_id uuid);
    CREATE TABLE labels_units(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, serial text, box_id uuid);
    INSERT INTO pallets VALUES ('${a}','${a}','100000000000000001'),('${b}','${b}','200000000000000002');
    INSERT INTO cartons VALUES ('${a}','${a}','AC','100000000000000003','${a}'),('${b}','${b}','BC','200000000000000004','${b}');
    INSERT INTO boxes VALUES ('${a}','${a}','AB','100000000000000005','${a}','${a}'),('${b}','${b}','BB','200000000000000006','${b}','${b}');
    INSERT INTO labels_units(company_id,serial,box_id) VALUES
      ('${a}','AUNIT','${a}'),('${b}','BUNIT','${b}'),
      ('${a}','LEGACY-CROSS-LINK','${b}'),('${b}','FOREIGN-CHILD','${a}');
  `);
  mocks.query.mockImplementation(async (sql, params) => db.query(sql, params));
  ({ GET } = await import('./route'));
}, 30000);
beforeEach(() => { mocks.company = a; mocks.query.mockClear(); });
afterAll(async () => {
  await db?.close();
  (globalThis as any)._rxtrace_pool = previousPool;
  vi.unstubAllEnvs();
});

const request = (code: string, company = a) => new Request(`http://localhost/api/search?code=${encodeURIComponent(code)}&company_id=${company}`);

describe('tenant-scoped search SQL', () => {
  it('denies an unauthenticated request before SQL executes', async () => {
    mocks.company = '';
    expect((await GET(request('AUNIT'))).status).toBe(401);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('rejects a foreign company ID before SQL executes', async () => {
    expect((await GET(request('BUNIT', b))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it.each(['BUNIT', 'BB', 'BC', '200000000000000002'])(
    'does not return Company B unit or packaging data for %s', async code => {
      expect((await GET(request(code))).status).toBe(404);
    }
  );
  it('preserves owned unit hierarchy and excludes foreign children from counts', async () => {
    const response = await GET(request('AUNIT'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      type: 'UNIT', serial: 'AUNIT', box_sscc: '100000000000000005',
      carton_sscc: '100000000000000003', pallet_sscc: '100000000000000001',
      counts: { units_in_box: 1, boxes_in_carton: 1, cartons_in_pallet: 1 },
    });
  });
  it('does not disclose a foreign parent through a historical cross-tenant link', async () => {
    const response = await GET(request('LEGACY-CROSS-LINK'));
    expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data.serial).toBe('LEGACY-CROSS-LINK');
    expect(data.box_sscc).toBeUndefined();
    expect(data.carton_sscc).toBeUndefined();
    expect(data.pallet_sscc).toBeUndefined();
  });
});
