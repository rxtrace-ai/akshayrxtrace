import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ db: { from: vi.fn() }, user: 'user-a', company: 'company-a' }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => mocks.db }));
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: async () => ({ auth: { getUser: async () => ({ data: { user: { id: mocks.user } }, error: null }) } }) }));
vi.mock('@/lib/company/resolve', () => ({ resolveCompanyIdFromRequest: async () => mocks.company }));
import { generationOperation } from './operation';

let rows: Map<string, any>;
let failSave: boolean;
beforeEach(() => {
  rows = new Map(); failSave = false; mocks.user = 'user-a'; mocks.company = 'company-a';
  mocks.db.from.mockImplementation(() => {
    let action = 'read'; let payload: any; const filters: Record<string, any> = {};
    const finish = async () => {
      if (action === 'insert') {
        const key = `${payload.company_id}:${payload.request_id}`;
        if (rows.has(key)) return { data: null, error: { code: '23505' } };
        const row = { ...payload, id: key, state: 'processing' }; rows.set(key, row);
        return { data: row, error: null };
      }
      const row = [...rows.values()].find(r => Object.entries(filters).every(([k,v]) => r[k] === v));
      if (action === 'update') {
        if (failSave) return { data: null, error: { code: 'timeout' } };
        if (row) Object.assign(row, payload);
      }
      return { data: row ?? null, error: null };
    };
    const q: any = {
      insert: (p: any) => { action = 'insert'; payload = p; return q; },
      update: (p: any) => { action = 'update'; payload = p; return q; },
      select: () => q, eq: (k: string, v: any) => { filters[k] = v; return q; },
      single: finish, maybeSingle: finish,
    };
    return q;
  });
});
const request = (key = 'request-1', body: any = { quantity: 2 }) => new Request('http://localhost/api/unit/create', {
  method: 'POST', headers: key ? { 'Idempotency-Key': key } : {}, body: JSON.stringify(body),
});
describe('generation operation claims', () => {
  it('requires request IDs before invoking generation', async () => {
    const generate = vi.fn();
    expect((await generationOperation('unit_create', generate)(request(''))).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });
  it('replays the original success without generating again', async () => {
    const generate = vi.fn(async (req: Request) => {
      expect(await req.json()).toEqual({ quantity: 2 });
      expect(req.headers.get('Idempotency-Key')).toBe('request-1');
      return Response.json({ serials: ['a','b'] });
    });
    const post = generationOperation('unit_create', generate);
    expect(await (await post(request())).json()).toEqual({ serials: ['a','b'], request_id: 'request-1' });
    expect(await (await post(request())).json()).toEqual({ serials: ['a','b'], request_id: 'request-1' });
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('treats a new user action as a new request ID', async () => {
    const generate = vi.fn(async () => Response.json({ ok: true }));
    const post = generationOperation('unit_create', generate);
    await post(request('request-a'));
    await post(request('request-b'));
    expect(generate).toHaveBeenCalledTimes(2);
  });
  it('allows only one concurrent worker for a duplicate request', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const generate = vi.fn(async () => { await gate; return Response.json({ success: true }); });
    const post = generationOperation('unit_create', generate);
    const first = post(request());
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    const duplicate = await post(request());
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).request_id).toBe('request-1');
    release(); expect((await first).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('denies payload, actor and endpoint reuse while isolating tenants', async () => {
    const generate = vi.fn(async () => Response.json({ ok: true }));
    const post = generationOperation('unit_create', generate);
    await post(request());
    expect((await post(request('request-1', { quantity: 3 }))).status).toBe(409);
    expect((await generationOperation('sscc_generate', generate)(request())).status).toBe(409);
    mocks.user = 'user-b'; expect((await post(request())).status).toBe(409);
    mocks.company = 'company-b'; expect((await post(request())).status).toBe(200);
  });
  it('never re-executes after a timeout or an unrecorded result', async () => {
    const generate = vi.fn(async () => { throw new Error('timeout after insert'); });
    const post = generationOperation('unit_create', generate);
    expect((await post(request())).status).toBe(503);
    const retry = await post(request());
    expect(retry.status).toBe(409);
    expect((await retry.json()).request_id).toBe('request-1');
    expect(generate).toHaveBeenCalledTimes(1);
    const success = vi.fn(async () => Response.json({ ok: true }));
    const next = generationOperation('unit_create', success); failSave = true;
    expect((await next(request('request-2'))).status).toBe(503);
    expect((await next(request('request-2'))).status).toBe(409);
    expect(success).toHaveBeenCalledTimes(1);
  });
  it('replays failed and partial insertion responses without new quota consumption', async () => {
    const generate = vi.fn(async () => Response.json({ imported: 1, error: 'partial insertion' }, { status: 500 }));
    const post = generationOperation('unit_create', generate);
    await post(request());
    const replay = await post(request());
    expect(replay.status).toBe(500);
    expect(await replay.json()).toEqual({ imported: 1, error: 'partial insertion', request_id: 'request-1' });
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('rejects a payload request ID that differs from the header', async () => {
    const generate = vi.fn();
    const response = await generationOperation('unit_create', generate)(request('request-1', { request_id: 'request-2' }));
    expect(response.status).toBe(400);
    expect((await response.json()).request_id).toBe('request-1');
    expect(generate).not.toHaveBeenCalled();
  });
});
