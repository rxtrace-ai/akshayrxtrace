import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  sessionMode: 'new' as 'new' | 'replay' | 'in_progress',
  masters: [] as any[],
  existingSerials: new Set<string>(),
  uniqueConflictSerial: null as string | null,
  insertErrorCode: null as string | null,
  insertErrorSerial: null as string | null,
  refundOk: true,
  complianceProfile: null as any,
  insertedRows: [] as any[],
  masterLookupCompanies: [] as string[],
  completions: [] as any[],
  consumption: [] as any[],
  refunds: [] as any[],
  generationBatches: [] as any[],
  generationBatchUpdates: [] as any[],
}));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: 'user-1', companyId: 'company-1', isOwner: true, seatRole: null } }),
  hasPermission: () => true,
  permissionError: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  canUseLine: async () => true,
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'companies') {
        let selected = '';
        const query = {
          select: (fields: string) => { selected = fields; return query; },
          eq: () => query,
          maybeSingle: async () => ({ data: selected === 'company_name' ? { company_name: 'RxTrace Co' } : { erp_ingestion_mode: 'both' }, error: null }),
        };
        return query;
      }
      if (table === 'unit_sku_master') {
        let company = '';
        let ids: string[] = [];
        const query = {
          select: () => query,
          eq: (field: string, value: string) => { if (field === 'company_id') company = value; return query; },
          in: (_field: string, values: string[]) => { ids = values; return query; },
          is: () => query,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: (value: any) => void) => {
            state.masterLookupCompanies.push(company);
            resolve({ data: state.masters.filter((row) => row.company_id === company && ids.includes(row.id)), error: null });
          },
        };
        return query;
      }
      if (table === 'company_compliance_profiles') {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: state.complianceProfile, error: null }),
        };
        return query;
      }
      if (table === 'labels_units') {
        let serial = '';
        const query = {
          select: () => query,
          eq: (field: string, value: string) => { if (field === 'serial') serial = value; return query; },
          maybeSingle: async () => ({ data: state.existingSerials.has(serial) ? { id: `existing-${serial}` } : null, error: null }),
          insert: (value: any) => ({
            select: async () => {
              const rows = Array.isArray(value) ? value : [value];
              const requestedSchemaError = state.insertErrorCode && (Array.isArray(value)
                ? !state.insertErrorSerial
                : rows.some((row) => row.serial === state.insertErrorSerial));
              if (requestedSchemaError) return { data: null, error: { code: state.insertErrorCode, message: state.insertErrorCode === 'PGRST204' ? "Could not find the 'sku_code' column of 'labels_units' in the schema cache" : 'database operation failed' } };
              if (state.uniqueConflictSerial && rows.some((row) => row.serial === state.uniqueConflictSerial)) return { data: null, error: { code: '23505', message: 'duplicate serial' } };
              if (rows.some((row) => row.mrp == null)) return { data: null, error: { code: '23502', message: 'mrp may not be null' } };
              state.insertedRows.push(...rows);
              return { data: rows.map((row, index) => ({ id: `inserted-${state.insertedRows.length}-${index}`, serial: row.serial, gtin: row.gtin, payload: row.payload })), error: null };
            },
          }),
        };
        return query;
      }
      if (table === 'code_generation_batches') {
        let selectedId = '';
        const query: any = {
          select: () => query,
          eq: (field: string, value: string) => { if (field === 'id') selectedId = value; return query; },
          maybeSingle: async () => ({ data: state.generationBatches.find((row) => row.id === selectedId) || null, error: null }),
          insert: (value: any) => ({ select: () => ({ single: async () => { const id = `generation-${state.generationBatches.length + 1}`; state.generationBatches.push({ ...value, id, status: value.status, meta: value.meta }); return { data: { id, batch_no: `ERP-${state.generationBatches.length}` }, error: null }; } }) }),
          update: (value: any) => ({ eq: async (_field: string, id: string) => { state.generationBatchUpdates.push(value); const row = state.generationBatches.find((item) => item.id === id); if (row) Object.assign(row, value); return { error: null }; } }),
        };
        return query;
      }
      throw new Error(`Unexpected table ${table}`);
    },
  }),
}));

vi.mock('@/lib/unitSkuMasterLink', () => ({
  resolveLegacySkuIdForCode: async () => null,
  resolveExactUnitSkuMasterId: async () => 'master-1',
}));

vi.mock('@/lib/erp/importSessions', () => ({
  beginErpImportSession: async () => {
    if (state.sessionMode === 'in_progress') return { mode: 'in_progress', sessionId: 'session-1' };
    if (state.sessionMode === 'replay') {
      const previous = state.completions.at(-1);
      return { mode: 'replay', sessionId: 'session-1', responseStatus: previous?.responseStatus || 200, result: previous?.result || { success: true, replay: true, imported: 5 } };
    }
    return { mode: 'new', sessionId: 'session-1' };
  },
  completeErpImportSession: async (input: any) => { state.completions.push(input); },
  computeErpImportRequestHash: () => 'hash-1',
  ErpImportIdempotencyError: class extends Error {},
}));

vi.mock('@/lib/entitlement/enforce', () => ({
  enforceEntitlement: async (input: any) => { state.consumption.push(input); return { allow: true, reason_code: 'ALLOWED' }; },
  refundEntitlement: async (input: any) => { state.refunds.push(input); return { ok: state.refundOk }; },
}));

vi.mock('@/lib/audit', () => ({ writeAuditLog: async () => undefined }));

const master = (overrides: Record<string, unknown> = {}) => ({
  id: 'master-1', company_id: 'company-1', sku_code: 'SKU1', gtin: '09506000134352', batch: 'LOT-1',
  mfd: '2025-01-02', expiry: '2027-01-02', mrp: '12.50', ...overrides,
});

function serialRows(count = 5, extra: Record<string, unknown> = {}, includeMaster = true) {
  return Array.from({ length: count }, (_, index) => ({
    ...(includeMaster ? { unit_sku_master_id: 'master-1' } : {}),
    serial_number: `TT-${index + 1}`,
    ...extra,
  }));
}

async function post(rows: any[], key = 'request-1', options: Record<string, unknown> = {}) {
  const { POST } = await import('./route');
  return (await POST(new Request('http://localhost/api/erp/ingest/unit', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify({ rows, plant_id: 'plant-1', production_line_id: 'line-1', ...options }),
  })))!;
}

describe('POST /api/erp/ingest/unit', () => {
  beforeEach(() => {
    state.sessionMode = 'new';
    state.masters = [master()];
    state.existingSerials = new Set();
    state.uniqueConflictSerial = null;
    state.insertErrorCode = null;
    state.insertErrorSerial = null;
    state.refundOk = true;
    state.complianceProfile = null;
    state.insertedRows = [];
    state.masterLookupCompanies = [];
    state.completions = [];
    state.consumption = [];
    state.refunds = [];
    state.generationBatches = [];
    state.generationBatchUpdates = [];
  });

  it('imports five Universal GS1 serials with selected SKU Master metadata', async () => {
    const response = await post(serialRows());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.results).toMatchObject({ total: 5, imported: 5, invalid: 0, duplicates: 0 });
    expect(state.masterLookupCompanies).toEqual(['company-1']);
    expect(state.insertedRows.map((row) => row.serial)).toEqual(['TT-1', 'TT-2', 'TT-3', 'TT-4', 'TT-5']);
    expect(state.insertedRows.map((row) => row.payload)).toEqual(['TT-1', 'TT-2', 'TT-3', 'TT-4', 'TT-5'].map((serial) => `0109506000134352112501021727010210LOT-1\u001d21${serial}`));
    expect(state.insertedRows.every((row) => row.mrp === '12.50' && row.mfd === '2025-01-02' && row.expiry === '2027-01-02')).toBe(true);
    expect(state.insertedRows.every((row) => row.unit_sku_master_id === 'master-1' && row.gtin === '09506000134352' && row.batch === 'LOT-1')).toBe(true);
    expect(state.insertedRows.every((row) => !Object.hasOwn(row, 'sku_code'))).toBe(true);
    expect(state.generationBatches).toHaveLength(1);
    expect(state.generationBatches[0]).toMatchObject({ source: 'ERP', batch_kind: 'imported', import_session_id: 'session-1', unit_sku_master_id: 'master-1', plant_id: 'plant-1', production_line_id: 'line-1', generation_family: 'UNIT' });
    expect(state.insertedRows.every((row) => row.generation_batch_id === 'generation-1' && row.import_session_id === 'session-1' && row.plant_id === 'plant-1' && row.production_line_id === 'line-1')).toBe(true);
    expect(body.import_session_id).toBe('session-1');
    expect(body.row_results.filter((item: any) => item.status === 'accepted').every((item: any) => item.id && item.generation_batch_id === 'generation-1')).toBe(true);
    expect(state.consumption).toHaveLength(1);
    expect(state.consumption[0]).toMatchObject({ quantity: 5 });
  });

  it('imports serial-only rows under an enabled Kenya profile', async () => {
    state.complianceProfile = {
      enabled: true,
      config: { fields: { productRegistration: true, manufacturingSiteGln: false, batch: true, mfd: true, expiry: true }, identifiers: {} },
    };
    const response = await post(serialRows(1), 'kenya-import', {
      compliance_profile: 'kenya-configurable-v1', country_code: 'KE', product_registration: 'KE-REG-1',
    });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ code_profile: 'kenya-configurable-v1', country_code: 'KE', results: { imported: 1 } });
    expect(state.insertedRows[0].payload).toBe('0109506000134352112501021727010210LOT-1\u001d21TT-1');
    expect(state.insertedRows[0]).not.toHaveProperty('sku_code');
  });

  it.each([
    ['MRP', { mrp: null }],
    ['manufacturing date', { mfd: null }],
  ])('rejects missing %s from the selected master before entitlement consumption', async (_field, missing) => {
    state.masters = [master(missing)];
    const response = await post(serialRows());
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.error.message).toContain('missing or has invalid required');
    expect(state.consumption).toHaveLength(0);
    expect(state.insertedRows).toHaveLength(0);
  });

  it.each([
    ['SKU', { sku_code: 'OTHER' }],
    ['GTIN', { gtin: '09506000134360' }],
    ['batch', { batch: 'WRONG-LOT' }],
    ['expiry date', { expiry_date: '2028-01-02' }],
    ['manufacturing date', { mfd: '2025-02-02' }],
    ['MRP', { mrp: '90.00' }],
  ])('rejects conflicting CSV %s before entitlement consumption', async (_field, mismatch) => {
    const response = await post(serialRows(5, mismatch));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.results).toMatchObject({ imported: 0, invalid: 5 });
    expect(body.results.errors[0].error.toLowerCase()).toContain(`${String(_field).toLowerCase()} does not match`);
    expect(state.consumption).toHaveLength(0);
    expect(state.insertedRows).toHaveLength(0);
  });

  it('does not resolve another company’s SKU Master record', async () => {
    state.masters = [master({ company_id: 'company-2' })];
    const response = await post(serialRows());
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.error.code).toBe('SKU_MASTER_NOT_FOUND');
    expect(state.masterLookupCompanies).toEqual(['company-1']);
    expect(state.consumption).toHaveLength(0);
  });

  it('keeps duplicate protection company scoped and does not charge an existing serial twice', async () => {
    state.existingSerials.add('TT-1');
    const response = await post(serialRows());
    const body = await response.json();
    expect(body.results).toMatchObject({ imported: 4, duplicates: 1, invalid: 0 });
    expect(state.consumption).toHaveLength(1);
    expect(state.consumption[0].quantity).toBe(4);
    expect(state.insertedRows.map((row) => row.serial)).not.toContain('TT-1');
  });

  it('refunds quota for a duplicate found during insertion after quota consumption', async () => {
    state.uniqueConflictSerial = 'TT-3';
    const response = await post(serialRows());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.results).toMatchObject({ imported: 4, duplicates: 1 });
    expect(state.consumption[0].quantity).toBe(5);
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]).toMatchObject({ quantity: 1, consumptionRequestId: 'erp:unit_ingest:session-1:batch:0' });
  });

  it('treats PostgREST missing-column rejection as terminal only after refund and replays it idempotently', async () => {
    state.insertErrorCode = 'PGRST204';
    const first = await post(serialRows(2), 'schema-rejection');
    const firstBody = await first.json();
    expect(first.status).toBe(422);
    expect(firstBody).toMatchObject({ success: false, error: { code: 'UNIT_INSERT_REJECTED' }, quota_refunded: 2 });
    expect(state.insertedRows).toHaveLength(0);
    expect(state.consumption).toHaveLength(1);
    expect(state.consumption[0]).toMatchObject({ quantity: 2, requestId: 'erp:unit_ingest:session-1:batch:0' });
    expect(state.refunds).toEqual([expect.objectContaining({ quantity: 2, consumptionRequestId: 'erp:unit_ingest:session-1:batch:0' })]);
    expect(state.completions.at(-1)).toMatchObject({ status: 'failed', responseStatus: 422 });

    state.sessionMode = 'replay';
    const replay = await post(serialRows(2), 'schema-rejection');
    expect(replay.status).toBe(422);
    expect(await replay.json()).toEqual(firstBody);
    expect(state.consumption).toHaveLength(1);
    expect(state.refunds).toHaveLength(1);
  });

  it('keeps quota consumed for an uncertain insert result', async () => {
    state.insertErrorCode = '08006';
    const response = await post(serialRows(2), 'uncertain-insert');
    const body = await response.json();
    expect(response.status).toBe(500);
    expect(body.error.code).toBe('INSERT_OUTCOME_UNKNOWN');
    expect(state.consumption).toHaveLength(1);
    expect(state.refunds).toHaveLength(0);
    expect(state.completions.at(-1)).toMatchObject({ status: 'failed', responseStatus: 500 });
  });

  it('does not mark a confirmed rejection terminal when the refund is not verified', async () => {
    state.insertErrorCode = 'PGRST204';
    state.refundOk = false;
    const response = await post(serialRows(2), 'refund-failure');
    const body = await response.json();
    expect(response.status).toBe(500);
    expect(body.error.code).toBe('QUOTA_RECONCILIATION_REQUIRED');
    expect(body.quota_refunded).toBe(0);
    expect(state.refunds).toHaveLength(1);
    expect(state.completions.at(-1)).toMatchObject({ status: 'failed', responseStatus: 500 });
  });

  it('keeps known partial commits and refunds only the uninserted and duplicate units', async () => {
    state.uniqueConflictSerial = 'TT-1';
    state.insertErrorCode = 'PGRST204';
    state.insertErrorSerial = 'TT-3';
    const response = await post(serialRows(5), 'partial-schema-rejection');
    const body = await response.json();
    expect(response.status).toBe(422);
    expect(body).toMatchObject({ import_session_id: 'session-1', results: { imported: 1, duplicates: 1 }, quota_refunded: 4 });
    expect(state.insertedRows.map((row) => row.serial)).toEqual(['TT-2']);
    expect(state.refunds).toEqual([expect.objectContaining({ quantity: 4, consumptionRequestId: 'erp:unit_ingest:session-1:batch:0' })]);
  });

  it('continues to accept generic ERP rows carrying all required metadata', async () => {
    const response = await post(serialRows(1, {
      sku_code: 'SKU1', gtin: '09506000134352', batch: 'LOT-1', expiry_date: '2027-01-02',
      mfd: '2025-01-02', mrp: '12.50',
    }, false));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.results.imported).toBe(1);
    expect(state.insertedRows[0]).toMatchObject({ sku_id: null, unit_sku_master_id: 'master-1', mrp: '12.50', mfd: '2025-01-02', import_session_id: 'session-1', generation_batch_id: 'generation-1' });
  });

  it('preserves an externally supplied complete GS1 payload byte for byte after adapter validation', async () => {
    const suppliedPayload = '0109506000134352112501021727010210LOT-1\u001d21TT-1';
    const response = await post(serialRows(1, { payload: suppliedPayload }), 'external-payload');
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.results.imported).toBe(1);
    expect(state.insertedRows[0].serial).toBe('TT-1');
    expect(state.insertedRows[0].payload).toBe(suppliedPayload);
    expect(state.insertedRows[0].gs1_payload).toBe(suppliedPayload);
  });

  it('replays completed sessions for the same request ID without a second quota charge', async () => {
    state.sessionMode = 'replay';
    const response = await post(serialRows(), 'same-request');
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.replay).toBe(true);
    expect(state.consumption).toHaveLength(0);
    expect(state.insertedRows).toHaveLength(0);
  });

  it('returns processing for an in-flight session with the same request ID', async () => {
    state.sessionMode = 'in_progress';
    const response = await post(serialRows(), 'same-request');
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body.error.message).toContain('already processing');
    expect(body.error.code).toBe('IMPORT_IN_PROGRESS');
    expect(state.consumption).toHaveLength(0);
  });
});
