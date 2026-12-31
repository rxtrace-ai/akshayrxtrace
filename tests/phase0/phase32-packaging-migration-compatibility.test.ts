import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const company = '00000000-0000-4000-8000-000000000301';
const actor = '00000000-0000-4000-8000-000000000302';
const master = '00000000-0000-4000-8000-000000000303';
const sku = '00000000-0000-4000-8000-000000000304';

function validSscc(body17: string) {
  const sum = body17.split('').reverse().reduce((total, char, index) => total + Number(char) * (index % 2 === 0 ? 3 : 1), 0);
  return `${body17}${(10 - (sum % 10)) % 10}`;
}

describe('Phase 3.2 packaging integrity with restored routines and DATE expiry', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE plants(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id));
      CREATE TABLE skus(id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_code text NOT NULL);
      CREATE TABLE unit_sku_master(id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_code text NOT NULL, gtin text, batch text NOT NULL, expiry date NOT NULL, deleted_at timestamptz);
      CREATE TABLE boxes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, carton_id uuid, pallet_id uuid, sku_id uuid, unit_sku_master_id uuid, sscc text, sscc_with_ai text);
      CREATE TABLE cartons(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, pallet_id uuid, sku_id uuid, unit_sku_master_id uuid, sscc text, sscc_with_ai text);
      CREATE TABLE pallets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, sku_id uuid, unit_sku_master_id uuid, sscc text, sscc_with_ai text);
      CREATE TABLE labels_units(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, box_id uuid, sku_id uuid, unit_sku_master_id uuid, gtin text, batch text, expiry date, serial text);
      CREATE TABLE aggregation_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, plant_id uuid, parent_level text NOT NULL, parent_code text NOT NULL, status text NOT NULL DEFAULT 'open', expected_child_count integer, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id), CONSTRAINT aggregation_sessions_status_check CHECK(status IN ('open','reconciled','submitted','cancelled')));
      CREATE TABLE aggregation_scan_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, session_id uuid, scan_status text NOT NULL, CONSTRAINT aggregation_scan_events_scan_status_check CHECK(scan_status IN ('accepted','duplicate','wrong_level','wrong_batch','invalid')));
      CREATE TABLE shipment_pallets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, pallet_id uuid NOT NULL, released_at timestamptz);
      CREATE TABLE traceability_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, shipment_id uuid, event_type text NOT NULL, event_time timestamptz NOT NULL, business_step text NOT NULL, disposition text NOT NULL, request_id text NOT NULL, correlation_id text, payload jsonb NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,event_type,request_id));
      CREATE FUNCTION phase0_aggregate(p_company_id uuid,p_level text,p_parent_code text,p_child_codes text[]) RETURNS integer LANGUAGE plpgsql AS $$
      DECLARE parent_id uuid; affected integer; BEGIN
        IF p_level='unit' THEN SELECT id INTO parent_id FROM boxes WHERE company_id=p_company_id AND sscc=p_parent_code; UPDATE labels_units SET box_id=parent_id WHERE company_id=p_company_id AND serial=ANY(p_child_codes);
        ELSIF p_level='box' THEN SELECT id INTO parent_id FROM cartons WHERE company_id=p_company_id AND sscc=p_parent_code; UPDATE boxes SET carton_id=parent_id WHERE company_id=p_company_id AND sscc=ANY(p_child_codes);
        ELSE SELECT id INTO parent_id FROM pallets WHERE company_id=p_company_id AND sscc=p_parent_code; UPDATE cartons SET pallet_id=parent_id WHERE company_id=p_company_id AND sscc=ANY(p_child_codes); END IF;
        GET DIAGNOSTICS affected=ROW_COUNT; RETURN affected;
      END $$;
    `);
    await db.exec(readFileSync('supabase/migrations/20261231010000_phase32_packaging_audit.sql', 'utf8'));
    // Simulate the deployed schema where Phase 3.2 exists but its Phase 0 dependency is missing.
    await db.exec('DROP FUNCTION public.phase0_aggregate(uuid,text,text,text[])');
    await db.exec(readFileSync('supabase/migrations/20270120030000_restore_phase0_aggregate.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20270120040000_fix_aggregation_expiry_type.sql', 'utf8'));
  }, 30000);
  afterAll(async () => { await db?.close(); });

  it('restores execution to service_role while denying client roles', async () => {
    const result = await db.query<{ service_role: boolean; anon: boolean; authenticated: boolean }>(`
      SELECT
        has_function_privilege('service_role', 'public.phase0_aggregate(uuid,text,text,text[])', 'EXECUTE') AS service_role,
        has_function_privilege('anon', 'public.phase0_aggregate(uuid,text,text,text[])', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'public.phase0_aggregate(uuid,text,text,text[])', 'EXECUTE') AS authenticated
    `);
    expect(result.rows).toEqual([{ service_role: true, anon: false, authenticated: false }]);
  });

  it('adds a valid unit link and persists DATE expiry in one trace event, including on retry', async () => {
    const box = validSscc('00012345678901234');
    await db.query('INSERT INTO companies(id) VALUES ($1)', [company]);
    await db.query('INSERT INTO skus(id,company_id,sku_code) VALUES ($1,$2,$3)', [sku, company, 'SKU-A']);
    await db.query('INSERT INTO unit_sku_master(id,company_id,sku_code,gtin,batch,expiry) VALUES ($1,$2,$3,$4,$5,$6)', [master, company, 'SKU-A', '09506000134352', 'B-1', '2027-12-31']);
    await db.query('INSERT INTO boxes(company_id,sku_id,unit_sku_master_id,sscc,sscc_with_ai) VALUES ($1,$2,$3,$4,$5)', [company, sku, master, box, `(00)${box}`]);
    await db.query('INSERT INTO labels_units(company_id,sku_id,unit_sku_master_id,gtin,batch,expiry,serial) VALUES ($1,$2,$3,$4,$5,$6,$7)', [company, sku, master, '09506000134352', 'B-1', '2027-12-31', 'UNIT-1']);
    const args = [company, 'unit', box, ['UNIT-1'], 'ADD', null, 'request-1', actor, 'device-1', null, '2026-12-27T10:00:00Z'];
    const first = await db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS data', args);
    const retry = await db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS data', args);
    const linked = await db.query('SELECT box_id FROM labels_units WHERE serial=$1', ['UNIT-1']);
    const events = await db.query("SELECT count(*)::int AS count FROM traceability_events WHERE event_type='aggregation'");
    const eventExpiry = await db.query<{ child_expiry: string; product_expiry: string; item_expiration_date: string }>(`
      SELECT
        payload->'rxtrace:children'->0->>'expiry' AS child_expiry,
        payload->'rxtrace:product'->>'expiry' AS product_expiry,
        payload->'ilmd'->>'itemExpirationDate' AS item_expiration_date
      FROM traceability_events
      WHERE event_type='aggregation' AND request_id='request-1'
    `);
    expect((first.rows[0] as any).data).toMatchObject({ duplicate: false, child_count: 1 });
    expect((retry.rows[0] as any).data).toMatchObject({ duplicate: true, child_count: 1 });
    expect((linked.rows[0] as any).box_id).toBeTruthy();
    expect((events.rows[0] as any).count).toBe(1);
    expect(eventExpiry.rows).toEqual([{ child_expiry: '2027-12-31', product_expiry: '2027-12-31', item_expiration_date: '2027-12-31' }]);
    await expect(db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [company, 'unit', box, ['UNIT-1'], 'ADD', null, 'request-1-new', actor, 'device-1', null, '2026-12-27T10:00:30Z'])).rejects.toThrow(/ALREADY_AGGREGATED/);
    const removed = await db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS data', [company, 'unit', box, ['UNIT-1'], 'DELETE', 'damaged packaging', 'request-1-remove', actor, 'device-1', null, '2026-12-27T10:01:00Z']);
    expect((removed.rows[0] as any).data).toMatchObject({ duplicate: false, child_count: 1 });
    const removedLink = await db.query('SELECT box_id FROM labels_units WHERE serial=$1', ['UNIT-1']);
    expect((removedLink.rows[0] as any).box_id).toBeNull();
  });

  it('rejects invalid SSCCs and cross-level duplicates', async () => {
    await expect(db.query("INSERT INTO boxes(company_id,sscc,sscc_with_ai) VALUES ($1,'000000000000000001','(00)000000000000000001')", [company])).rejects.toThrow(/INVALID_SSCC/);
    const box = validSscc('00012345678901234');
    await expect(db.query('INSERT INTO cartons(company_id,sscc,sscc_with_ai) VALUES ($1,$2,$3)', [company, box, `(00)${box}`])).rejects.toThrow(/DUPLICATE_SSCC/);
  });

  it('links boxes into cartons and cartons into pallets with separate trace events', async () => {
    const box = validSscc('00012345678901234');
    const carton = validSscc('00012345678901237');
    const pallet = validSscc('00012345678901238');
    await db.query('INSERT INTO cartons(company_id,sku_id,unit_sku_master_id,sscc,sscc_with_ai) VALUES ($1,$2,$3,$4,$5)', [company, sku, master, carton, `(00)${carton}`]);
    await db.query('INSERT INTO pallets(company_id,sku_id,unit_sku_master_id,sscc,sscc_with_ai) VALUES ($1,$2,$3,$4,$5)', [company, sku, master, pallet, `(00)${pallet}`]);
    await db.query("SELECT public.phase1_aggregate_with_event($1,'box',$2,$3,'ADD',NULL,'box-pack',$4,'device-1',NULL,$5)", [company, carton, [box], actor, '2026-12-27T10:00:00Z']);
    await db.query("SELECT public.phase1_aggregate_with_event($1,'carton',$2,$3,'ADD',NULL,'carton-pack',$4,'device-1',NULL,$5)", [company, pallet, [carton], actor, '2026-12-27T10:01:00Z']);
    const linkedBox = await db.query('SELECT carton_id FROM boxes WHERE sscc=$1', [box]);
    const linkedCarton = await db.query('SELECT pallet_id FROM cartons WHERE sscc=$1', [carton]);
    const events = await db.query("SELECT count(*)::int AS count FROM traceability_events WHERE event_type='aggregation' AND request_id IN ('box-pack','carton-pack')");
    expect((linkedBox.rows[0] as any).carton_id).toBeTruthy();
    expect((linkedCarton.rows[0] as any).pallet_id).toBeTruthy();
    expect((events.rows[0] as any).count).toBeGreaterThanOrEqual(2);
    const palletId = (linkedCarton.rows[0] as any).pallet_id;
    await db.query('INSERT INTO shipment_pallets(company_id,pallet_id) VALUES ($1,$2)', [company, palletId]);
    await expect(db.query("SELECT public.phase1_aggregate_with_event($1,'carton',$2,$3,'DELETE','shipment locked','deagg-after-shipment',$4,'device-1',NULL,$5)", [company, pallet, [carton], actor, '2026-12-27T10:02:00Z'])).rejects.toThrow(/SHIPPED_HIERARCHY_LOCKED/);
    await db.query('UPDATE shipment_pallets SET released_at=$3 WHERE company_id=$1 AND pallet_id=$2', [company, palletId, '2026-12-27T10:03:00Z']);
    const released = await db.query("SELECT public.phase1_aggregate_with_event($1,'carton',$2,$3,'DELETE','reused after receipt','deagg-after-release',$4,'device-1',NULL,$5) AS data", [company, pallet, [carton], actor, '2026-12-27T10:03:00Z']);
    expect((released.rows[0] as any).data).toMatchObject({ duplicate: false, child_count: 1 });
    const releasedLink = await db.query('SELECT pallet_id FROM cartons WHERE sscc=$1', [carton]);
    expect((releasedLink.rows[0] as any).pallet_id).toBeNull();
  });

  it('rejects a different batch/master without leaving a child link', async () => {
    const box = validSscc('00012345678901236');
    const otherMaster = '00000000-0000-4000-8000-000000000305';
    await db.query('INSERT INTO unit_sku_master(id,company_id,sku_code,gtin,batch,expiry) VALUES ($1,$2,$3,$4,$5,$6)', [otherMaster, company, 'SKU-A', '09506000134352', 'B-2', '2027-12-31']);
    await db.query('INSERT INTO boxes(company_id,sku_id,unit_sku_master_id,sscc,sscc_with_ai) VALUES ($1,$2,$3,$4,$5)', [company, sku, master, box, `(00)${box}`]);
    await db.query('INSERT INTO labels_units(company_id,sku_id,unit_sku_master_id,gtin,batch,expiry,serial) VALUES ($1,$2,$3,$4,$5,$6,$7)', [company, sku, otherMaster, '09506000134352', 'B-2', '2027-12-31', 'UNIT-3']);
    const args = [company, 'unit', box, ['UNIT-3'], 'ADD', null, 'request-3', actor, 'device-1', null, '2026-12-27T10:00:00Z'];
    await expect(db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', args)).rejects.toThrow(/INCOMPATIBLE_PRODUCT/);
    const linked = await db.query('SELECT box_id FROM labels_units WHERE serial=$1', ['UNIT-3']);
    expect((linked.rows[0] as any).box_id).toBeNull();
  });

  it('pauses, resumes, and cancels sessions idempotently with retained event history', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000306';
    await db.query("INSERT INTO aggregation_sessions(id,company_id,parent_level,parent_code) VALUES ($1,$2,'box','session-box')", [sessionId, company]);
    const pauseArgs = [company, sessionId, 'pause', 'session-pause-1', actor, 'device-1', '2026-12-27T10:00:00Z'];
    const paused = await db.query('SELECT public.phase1_transition_aggregation_session($1,$2,$3,$4,$5,$6,$7) AS data', pauseArgs);
    const replay = await db.query('SELECT public.phase1_transition_aggregation_session($1,$2,$3,$4,$5,$6,$7) AS data', pauseArgs);
    expect((paused.rows[0] as any).data).toMatchObject({ duplicate: false, status: 'paused' });
    expect((replay.rows[0] as any).data).toMatchObject({ duplicate: true, status: 'paused' });
    await db.query("SELECT public.phase1_transition_aggregation_session($1,$2,'resume','session-resume-1',$3,'device-1',$4)", [company, sessionId, actor, '2026-12-27T10:01:00Z']);
    await db.query("SELECT public.phase1_transition_aggregation_session($1,$2,'cancel','session-cancel-1',$3,'device-1',$4)", [company, sessionId, actor, '2026-12-27T10:02:00Z']);
    const final = await db.query('SELECT status FROM aggregation_sessions WHERE id=$1', [sessionId]);
    const events = await db.query('SELECT count(*)::int AS count FROM aggregation_session_events WHERE session_id=$1', [sessionId]);
    expect((final.rows[0] as any).status).toBe('cancelled');
    expect((events.rows[0] as any).count).toBe(3);
  });

  it('rolls back the hierarchy link if trace event insertion fails', async () => {
    const box = validSscc('00012345678901235');
    await db.query('INSERT INTO boxes(company_id,sku_id,unit_sku_master_id,sscc,sscc_with_ai) VALUES ($1,$2,$3,$4,$5)', [company, sku, master, box, `(00)${box}`]);
    await db.query('INSERT INTO labels_units(company_id,sku_id,unit_sku_master_id,gtin,batch,expiry,serial) VALUES ($1,$2,$3,$4,$5,$6,$7)', [company, sku, master, '09506000134352', 'B-1', '2027-12-31', 'UNIT-2']);
    await db.exec("CREATE FUNCTION fail_trace_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'trace write failed'; END $$; CREATE TRIGGER fail_trace_event BEFORE INSERT ON traceability_events FOR EACH ROW EXECUTE FUNCTION fail_trace_event();");
    const args = [company, 'unit', box, ['UNIT-2'], 'ADD', null, 'request-2', actor, 'device-1', null, '2026-12-27T10:00:00Z'];
    await expect(db.query('SELECT public.phase1_aggregate_with_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', args)).rejects.toThrow(/trace write failed/);
    const linked = await db.query('SELECT box_id FROM labels_units WHERE serial=$1', ['UNIT-2']);
    expect((linked.rows[0] as any).box_id).toBeNull();
  });
});
