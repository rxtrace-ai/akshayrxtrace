import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migration = readFileSync('supabase/migrations/20270115010000_phase44_enterprise_audit_reporting.sql', 'utf8');

describe('Phase 4.4 audit and reporting migration', () => {
  let db: PGlite;
  let legacyAuditSnapshot: Record<string, unknown>;
  const company = '00000000-0000-4000-8000-000000000801';
  const otherCompany = '00000000-0000-4000-8000-000000000811';
  const actor = '00000000-0000-4000-8000-000000000802';
  const plant = '00000000-0000-4000-8000-000000000803';
  const otherPlant = '00000000-0000-4000-8000-000000000813';
  const line = '00000000-0000-4000-8000-000000000804';
  const legacyAuditId = '00000000-0000-4000-8000-000000000805';

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE seats(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), user_id uuid, role text, status text, active boolean, full_name text);
      CREATE TABLE plants(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), status text);
      CREATE TABLE plant_production_lines(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), plant_id uuid REFERENCES plants(id), is_active boolean);
      CREATE TABLE shipments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id), plant_id uuid, production_line_id uuid, shipment_number text NOT NULL, request_id text NOT NULL, destination_name text NOT NULL, status text NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE audit_logs(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
        actor text NOT NULL, action text NOT NULL, status text NOT NULL CHECK(status IN ('success','failed')),
        integration_system text, metadata jsonb, created_at timestamptz DEFAULT now(),
        correlation_id text, entity_type text, entity_id text, before_state_json jsonb, after_state_json jsonb,
        old_value jsonb, new_value jsonb, performed_by uuid
      );
      ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
      CREATE FUNCTION prevent_audit_log_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'PHASE-9: Audit logs are immutable. UPDATE operations are not allowed on audit_logs table.'; END;
      $$;
      CREATE TRIGGER audit_logs_prevent_update BEFORE UPDATE ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_update();
      CREATE FUNCTION prevent_audit_log_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'PHASE-9: Audit logs are immutable. DELETE operations are not allowed on audit_logs table.'; END;
      $$;
      CREATE TRIGGER audit_logs_prevent_delete BEFORE DELETE ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_delete();
      CREATE TABLE code_generation_batches(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id),
        batch_no text NOT NULL, generation_family text NOT NULL, source text, status text NOT NULL,
        sku_code_snapshot text, product_batch_snapshot text, requested_qty integer NOT NULL,
        generated_qty integer NOT NULL DEFAULT 0, failed_qty integer NOT NULL DEFAULT 0,
        request_id text, created_by uuid, plant_id uuid, production_line_id uuid,
        meta jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO companies(id,user_id) VALUES ('${company}','${actor}'),('${otherCompany}',NULL);
      INSERT INTO audit_logs(id,company_id,actor,action,status,metadata,correlation_id,entity_type,entity_id,before_state_json,after_state_json,created_at)
        VALUES ('${legacyAuditId}','${company}','legacy-actor','legacy.event','success','{"plant_id":"${plant}"}','legacy-request','legacy_resource','legacy-1','{"before":true}','{"after":true}','2026-12-01T12:00:00Z');
      INSERT INTO seats(id,company_id,user_id,role,status,active,full_name) VALUES ('${actor}','${company}','${actor}','company_admin','active',true,'Akshay Example');
      INSERT INTO plants(id,company_id,status) VALUES ('${plant}','${company}','active'),('${otherPlant}','${otherCompany}','active');
      INSERT INTO plant_production_lines(id,company_id,plant_id,is_active) VALUES ('${line}','${company}','${plant}',true);`);
    const legacy = await db.query<any>(`SELECT id,company_id,actor,action,status,metadata,correlation_id,entity_type,entity_id,before_state_json,after_state_json,created_at FROM audit_logs WHERE id=$1`, [legacyAuditId]);
    legacyAuditSnapshot = legacy.rows[0];
    await db.exec(migration);
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('leaves legacy audit rows unchanged, keeps their UPDATE guard, copies history once, and serves scoped reports', async () => {
    const legacy = await db.query<any>(`SELECT id,company_id,actor,action,status,metadata,correlation_id,entity_type,entity_id,before_state_json,after_state_json,created_at
      FROM audit_logs WHERE id=$1`, [legacyAuditId]);
    expect(legacy.rows).toHaveLength(1);
    expect(legacy.rows[0]).toEqual(legacyAuditSnapshot);
    expect(legacy.rows[0]).toMatchObject({ id: legacyAuditId, action: 'legacy.event', actor: 'legacy-actor', correlation_id: 'legacy-request' });
    await expect(db.query(`UPDATE audit_logs SET action='changed' WHERE id=$1`, [legacyAuditId])).rejects.toThrow(/PHASE-9: Audit logs are immutable/);

    const copied = await db.query<any>(`SELECT source_audit_log_id,company_id,action,request_id,resource_type,resource_id,plant_id
      FROM phase44_audit_events WHERE source_audit_log_id=$1`, [legacyAuditId]);
    expect(copied.rows).toEqual([expect.objectContaining({
      source_audit_log_id: legacyAuditId, company_id: company, action: 'legacy.event', request_id: 'legacy-request',
      resource_type: 'legacy_resource', resource_id: 'legacy-1',
    })]);
    await db.exec(migration);
    const copyCount = await db.query<any>(`SELECT count(*)::int AS count FROM phase44_audit_events WHERE source_audit_log_id=$1`, [legacyAuditId]);
    expect(copyCount.rows[0].count).toBe(1);

    const inserted = await db.query<any>(`INSERT INTO phase44_audit_events(company_id,actor,action,status,plant_id,production_line_id,resource_type,resource_id)
      VALUES ($1,'phase44-actor','shipment.received','success',$2,$3,'shipments','SHIP-NEW') RETURNING id`, [company, plant, line]);
    expect(inserted.rows).toHaveLength(1);
    const permitted = await db.query<any>(`SELECT action,resource_id FROM phase44_audit_events
      WHERE company_id=$1 AND plant_id=ANY(ARRAY[$2::uuid]) AND production_line_id=ANY(ARRAY[$3::uuid])`, [company, plant, line]);
    expect(permitted.rows).toContainEqual({ action: 'shipment.received', resource_id: 'SHIP-NEW' });
    const report = await db.query<any>(`SELECT public.phase44_operational_summary(
      $1,now()-interval '1 day',now(),ARRAY[$2::uuid],ARRAY[$3::uuid],false) AS data`, [company, plant, line]);
    expect(report.rows[0].data.shipments.received).toBe(1);
    const security = await db.query<any>(`SELECT c.relrowsecurity AS ledger_rls,
      has_table_privilege('authenticated','public.phase44_audit_events','SELECT') AS authenticated_can_read,
      has_table_privilege('service_role','public.phase44_audit_events','SELECT') AS service_can_read
      FROM pg_class c WHERE c.oid='public.phase44_audit_events'::regclass`);
    expect(security.rows[0]).toEqual({ ledger_rls: true, authenticated_can_read: false, service_can_read: true });
  });

  it('captures a structured generation event without copying secret or raw payload fields', async () => {
    await db.query(`INSERT INTO code_generation_batches(company_id,batch_no,generation_family,status,sku_code_snapshot,product_batch_snapshot,requested_qty,generated_qty,failed_qty,request_id,created_by,plant_id,production_line_id,meta)
      VALUES ($1,'B-801','UNIT','SUCCESS','SKU-801','LOT-801',12,12,0,'req-801',$2,$3,$4,'{"box_count":3,"api_token":"should-not-be-copied"}')`, [company, actor, plant, line]);
    const result = await db.query<any>(`SELECT company_id,actor_user_id,actor_role,plant_id,action,status,resource_type,request_id,new_state,search_text FROM phase44_audit_events WHERE request_id='req-801'`);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      company_id: company, actor_user_id: actor, actor_role: 'company_admin', plant_id: plant,
      action: 'generation.unit.completed', status: 'success', resource_type: 'code_generation_batches', request_id: 'req-801',
    });
    expect(result.rows[0].new_state).toMatchObject({ generated_qty: 12, sku_code: 'SKU-801', batch: 'LOT-801' });
    expect(JSON.stringify(result.rows[0].new_state)).not.toContain('should-not-be-copied');
    expect(result.rows[0].search_text).toContain('LOT-801');
  });

  it('records shipment state transitions with before and after state', async () => {
    const inserted = await db.query<any>(`INSERT INTO shipments(company_id,plant_id,production_line_id,shipment_number,request_id,destination_name,status,created_by,created_at)
      VALUES ($1,$2,$3,'SHIP-801','ship-req-1','Clinic A','draft',$4,now()-interval '2 days') RETURNING id`, [company, plant, line, actor]);
    const id = inserted.rows[0].id;
    await db.query(`UPDATE shipments SET status='dispatched' WHERE id=$1`, [id]);
    const events = await db.query<any>(`SELECT action,status,previous_state,new_state,plant_id,production_line_id,actor_role,created_at FROM phase44_audit_events WHERE resource_type='shipments' AND request_id='ship-req-1' ORDER BY action`);
    expect(events.rows.map((event) => event.action)).toEqual(['shipment.created', 'shipment.dispatched']);
    expect(events.rows[1]).toMatchObject({ status: 'success', plant_id: plant, production_line_id: line, actor_role: 'company_admin' });
    expect(events.rows[1].previous_state.status).toBe('draft');
    expect(events.rows[1].new_state.status).toBe('dispatched');
    expect(new Date(events.rows[1].created_at).getTime()).toBeGreaterThan(new Date(events.rows[0].created_at).getTime());
  });

  it('blocks audit edits, blocks hard company deletion, and aggregates only the requested tenant and plant scope', async () => {
    await db.query(`INSERT INTO phase44_audit_events(company_id,actor,action,status,plant_id,created_at) VALUES
      ($1,'actor','aggregation.scan.accepted','success',$2,now()),
      ($3,'actor','aggregation.scan.accepted','success',$4,now())`, [company, plant, otherCompany, otherPlant]);
    await expect(db.query(`UPDATE audit_logs SET action='changed' WHERE company_id=$1`, [company])).rejects.toThrow();
    await expect(db.query(`DELETE FROM audit_logs WHERE company_id=$1`, [company])).rejects.toThrow();
    await expect(db.query(`DELETE FROM companies WHERE id=$1`, [company])).rejects.toThrow();

    const summary = await db.query<any>(`SELECT public.phase44_operational_summary($1,now()-interval '1 day',now(),ARRAY[$2::uuid],ARRAY[]::uuid[],false) AS data`, [company, plant]);
    expect(summary.rows[0].data.aggregation.accepted_scans).toBe(1);
    expect(summary.rows[0].data.production.units_generated).toBe(12);
    const noScope = await db.query<any>(`SELECT public.phase44_operational_summary($1,now()-interval '1 day',now(),ARRAY[]::uuid[],ARRAY[]::uuid[],false) AS data`, [company]);
    expect(noScope.rows[0].data.aggregation.accepted_scans).toBe(0);
    const lineSummary = await db.query<any>(`SELECT public.phase44_operational_summary($1,now()-interval '1 day',now(),ARRAY[]::uuid[],ARRAY[$2::uuid],false) AS data`, [company, line]);
    expect(lineSummary.rows[0].data.production.units_generated).toBe(12);
    const intersected = await db.query<any>(`SELECT public.phase44_operational_summary($1,now()-interval '1 day',now(),ARRAY[$2::uuid],ARRAY[]::uuid[],false,$2,$3) AS data`, [company, plant, otherPlant]);
    expect(intersected.rows[0].data.production.units_generated).toBe(0);
    await db.query(`INSERT INTO phase44_audit_events(company_id,actor,action,status,plant_id) VALUES ($1,'actor','printing.job.reprinted','success',$2)`, [company, plant]);
    const printSummary = await db.query<any>(`SELECT public.phase44_operational_summary($1,now()-interval '1 day',now(),ARRAY[$2::uuid],ARRAY[]::uuid[],false) AS data`, [company, plant]);
    expect(printSummary.rows[0].data.printing.reprints).toBe(1);
    const security = await db.query<any>(`SELECT relrowsecurity FROM pg_class WHERE oid='public.phase44_audit_events'::regclass`);
    expect(security.rows[0].relrowsecurity).toBe(true);
  });

  it('rejects summary windows longer than ninety days', async () => {
    await expect(db.query(`SELECT public.phase44_operational_summary($1,now()-interval '91 days',now(),ARRAY[]::uuid[],ARRAY[]::uuid[],true)`, [company])).rejects.toThrow(/INVALID_REPORT_SCOPE/);
  });
});
