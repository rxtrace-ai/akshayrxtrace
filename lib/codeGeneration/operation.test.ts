import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ db: { from: vi.fn() }, user: 'user-a', company: 'company-a', reconcile: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => mocks.db }));
vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: mocks.user, companyId: mocks.company, isOwner: true, seatRole: null } }),
  hasPermission: () => true,
  canUseLine: async () => true,
  permissionError: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
}));
vi.mock('@/lib/codeGeneration/reconcile', () => ({ reconcileGenerationAttempt: mocks.reconcile }));
import { generationOperation } from './operation';

let rows: Map<string, any>;
let failSave: boolean;
beforeEach(() => {
  rows = new Map(); failSave = false; mocks.user = 'user-a'; mocks.company = 'company-a';
  mocks.reconcile.mockReset().mockResolvedValue({ kind: 'retry' });
  mocks.db.from.mockImplementation((table: string) => {
    let action = 'read'; let payload: any; const filters: Record<string, any> = {};
    const finish = async () => {
      if (action === 'insert') {
        const key = `${payload.company_id}:${payload.request_id}`;
        if (rows.has(key)) return { data: null, error: { code: '23505' } };
        const row = { ...payload, id: key, state: 'processing', created_at: new Date().toISOString() }; rows.set(key, row);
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
      is: (k: string, v: any) => { filters[k] = v; return q; },
      in: (k: string, v: any[]) => { filters[k] = v; return q; },
      then: (resolve: any, reject: any) => Promise.resolve(table === 'generation_operations' ? finish() : { data: [], error: null }).then(resolve, reject),
      single: finish, maybeSingle: finish,
    };
    return q;
  });
});
const request = (key = 'request-1', body: any = { quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' }) => new Request('http://localhost/api/unit/create', {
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
      expect(await req.json()).toEqual({ quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' });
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
  it('marks ordinary client failures failed for audit and does not complete or replay them', async () => {
    const generate = vi.fn(async () => Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid GTIN' } }, { status: 400 }));
    const post = generationOperation('unit_create', generate);
    const response = await post(request());
    expect(response.status).toBe(400);
    expect(rows.get('company-a:request-1').state).toBe('failed');
    expect(rows.get('company-a:request-1').response_json).toBeUndefined();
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
    expect((await post(request('request-1', { quantity: 3, plant_id: 'plant-a', production_line_id: 'line-a' }))).status).toBe(409);
    expect((await generationOperation('sscc_generate', generate)(request())).status).toBe(409);
    mocks.user = 'user-b'; expect((await post(request())).status).toBe(409);
    mocks.company = 'company-b'; expect((await post(request())).status).toBe(200);
  });
  it('never re-executes after a timeout or an unrecorded result', async () => {
    mocks.reconcile.mockResolvedValue({ kind: 'uncertain' });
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
  it('keeps a confirmed side-effect-free failure terminal and requires a fresh ID', async () => {
    const generate = vi.fn().mockResolvedValueOnce(Response.json({ success: false }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ success: true, items: [{ serial: 'one' }] }));
    const post = generationOperation('unit_create', generate);
    const failed = await post(request());
    expect(failed.status).toBe(409);
    expect((await failed.json()).error.code).toBe('GENERATION_FAILED');
    const retry = await post(request());
    expect(retry.status).toBe(409);
    expect((await retry.json()).error.code).toBe('REQUEST_ALREADY_FAILED');
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await post(request('request-2'))).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(2);
  });
  it('does not reuse a failed request ID after a verified no-side-effect result', async () => {
    const key = '875d16c6-87d6-4c70-960f-ef5e1fdc694d';
    const body = { request_id: key, unit_sku_master_id: 'sku-1', quantity: 1, code_type: 'DATAMATRIX', compliance_ack: true, compliance_profile: 'universal', plant_id: 'plant-a', production_line_id: 'line-a' };
    rows.set(`company-a:${key}`, {
      id: '5e2bd19e-74eb-4059-9d60-37e09aaf8ebd', company_id: 'company-a', actor_id: 'user-a',
      endpoint: 'unit_create', request_id: key,
      request_hash: (await import('@/lib/user/idempotency')).hashRequestBody(body),
      state: 'failed', created_at: '2026-12-26T10:55:55.994Z', lease_at: '2026-12-26T12:10:30.367Z',
      response_status: null, response_json: null,
    });
    const generate = vi.fn(async (forwarded: Request) => {
      expect(forwarded.headers.get('Idempotency-Key')).toBe(key);
      expect(await forwarded.json()).toEqual(body);
      return Response.json({ success: true, items: [{ serial: 'one' }] });
    });
    const post = generationOperation('unit_create', generate);
    const first = await post(request(key, body));
    expect(first.status).toBe(409);
    expect((await first.json()).error.code).toBe('REQUEST_ALREADY_FAILED');
    expect(generate).not.toHaveBeenCalled();
  });
  it('returns the committed label result when the generator reports a late server error', async () => {
    mocks.reconcile.mockResolvedValue({ kind: 'complete', status: 200, payload: { success: true, items: [{ serial: 'committed' }] } });
    const generate = vi.fn(async () => Response.json({ success: false }, { status: 500 }));
    const post = generationOperation('unit_create', generate);
    const first = await post(request());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true, items: [{ serial: 'committed' }], request_id: 'request-1' });
    expect((await post(request())).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('recovers the exact stale processing request after verifying no side effects', async () => {
    const key = '875d16c6-87d6-4c70-960f-ef5e1fdc694d';
    rows.set(`company-a:${key}`, {
      id: '5e2bd19e-74eb-4059-9d60-37e09aaf8ebd', company_id: 'company-a', actor_id: 'user-a',
      endpoint: 'unit_create', request_id: key, request_hash: (await import('@/lib/user/idempotency')).hashRequestBody({ quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' }),
      state: 'processing', created_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), lease_at: null,
      response_status: null, response_json: null,
    });
    const generate = vi.fn(async () => Response.json({ success: true, items: [{ serial: 'one' }] }));
    const post = generationOperation('unit_create', generate);
    const first = await post(request(key));
    expect(first.status).toBe(200);
    expect((await first.json()).request_id).toBe(key);
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await post(request(key))).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('lets only one simultaneous stale retry pass the timestamp compare-and-set', async () => {
    const key = 'request-1';
    rows.set('company-a:request-1', {
      id: 'old', company_id: 'company-a', actor_id: 'user-a', endpoint: 'unit_create', request_id: key,
      request_hash: (await import('@/lib/user/idempotency')).hashRequestBody({ quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' }),
      state: 'processing', created_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), lease_at: null,
    });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const generate = vi.fn(async () => { await gate; return Response.json({ success: true, items: [{ serial: 'one' }] }); });
    const post = generationOperation('unit_create', generate);
    const first = post(request());
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    expect((await post(request())).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('replays a reconciled completed result without generating or consuming again', async () => {
    const generate = vi.fn();
    const post = generationOperation('unit_create', generate);
    rows.set('company-a:request-1', {
      id: 'old', company_id: 'company-a', actor_id: 'user-a', endpoint: 'unit_create', request_id: 'request-1',
      request_hash: (await import('@/lib/user/idempotency')).hashRequestBody({ quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' }), state: 'processing',
      created_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), lease_at: null,
    });
    mocks.reconcile.mockResolvedValueOnce({ kind: 'complete', status: 200, payload: { success: true, items: [{ serial: 'old' }] } });
    expect((await post(request())).status).toBe(200);
    expect(generate).not.toHaveBeenCalled();
    expect((await post(request())).status).toBe(200);
    expect(generate).not.toHaveBeenCalled();
  });
  it('keeps uncertain label or quota outcomes blocked', async () => {
    const generate = vi.fn();
    const post = generationOperation('unit_create', generate);
    rows.set('company-a:request-1', {
      id: 'old', company_id: 'company-a', actor_id: 'user-a', endpoint: 'unit_create', request_id: 'request-1',
      request_hash: (await import('@/lib/user/idempotency')).hashRequestBody({ quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' }), state: 'processing',
      created_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), lease_at: null,
    });
    mocks.reconcile.mockResolvedValue({ kind: 'uncertain' });
    expect((await post(request())).status).toBe(503);
    expect(generate).not.toHaveBeenCalled();
  });

  it('closes a fully refunded stale unit failure and accepts a new request ID for the next batch', async () => {
    const key = 'f9e2c57e-9ecc-4d69-9455-75a1b3390f91';
    const body = { quantity: 2, plant_id: 'plant-a', production_line_id: 'line-a' };
    rows.set(`company-a:${key}`, {
      id: 'old-unit', company_id: 'company-a', actor_id: 'user-a', endpoint: 'unit_create', request_id: key,
      request_hash: (await import('@/lib/user/idempotency')).hashRequestBody(body), state: 'processing',
      created_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), lease_at: null,
    });
    mocks.reconcile.mockResolvedValueOnce({ kind: 'failed' });
    const generate = vi.fn(async () => Response.json({ success: true, items: [{ serial: 'fresh-unit' }] }));
    const post = generationOperation('unit_create', generate);
    const response = await post(request(key, body));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('GENERATION_FAILED');
    expect(rows.get(`company-a:${key}`).state).toBe('failed');
    expect((await post(request(key, body))).status).toBe(409);
    expect((await post(request('fresh-unit-request', body))).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('recovers a committed SSCC result after a lost response without generating again', async () => {
    const payload = { success: true, data: { generation_batch_id: 'sscc-batch', boxes: [{ id: 'box-a', sscc: '0001' }] } };
    mocks.reconcile.mockResolvedValue({ kind: 'complete', status: 200, payload });
    const generate = vi.fn(async () => Response.json({ success: false }, { status: 500 }));
    const post = generationOperation('sscc_generate', generate);
    const first = await post(request('sscc-lost-response'));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ...payload, request_id: 'sscc-lost-response' });
    expect((await post(request('sscc-lost-response'))).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(rows.get('company-a:sscc-lost-response').state).toBe('completed');
  });

  it('allows only one active SSCC worker for concurrent duplicate requests', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const generate = vi.fn(async () => { await gate; return Response.json({ success: true }); });
    const post = generationOperation('sscc_generate', generate);
    const first = post(request('sscc-concurrent'));
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    const duplicate = await post(request('sscc-concurrent'));
    expect(duplicate.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('rejects a payload request ID that differs from the header', async () => {
    const generate = vi.fn();
    const response = await generationOperation('unit_create', generate)(request('request-1', { request_id: 'request-2', plant_id: 'plant-a', production_line_id: 'line-a' }));
    expect(response.status).toBe(400);
    expect((await response.json()).request_id).toBe('request-1');
    expect(generate).not.toHaveBeenCalled();
  });
});
