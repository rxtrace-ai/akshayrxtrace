import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 5.2 shared operational context migration', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000a01';
  const otherCompany = '00000000-0000-4000-8000-000000000a02';
  const plant = '00000000-0000-4000-8000-000000000a03';
  const otherPlant = '00000000-0000-4000-8000-000000000a04';
  const line = '00000000-0000-4000-8000-000000000a05';
  const otherLine = '00000000-0000-4000-8000-000000000a06';
  const generationBatch = '00000000-0000-4000-8000-000000000a07';
  const legacyUnit = '00000000-0000-4000-8000-000000000a08';
  const session = '00000000-0000-4000-8000-000000000a09';
  const shipment = '00000000-0000-4000-8000-000000000a0a';
  const manifest = '00000000-0000-4000-8000-000000000a0b';
  const legacyAudit = '00000000-0000-4000-8000-000000000a0c';
  let legacyAuditSnapshot: Record<string, unknown>;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE TABLE public.companies(id uuid PRIMARY KEY);
      CREATE TABLE public.plants(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id), status text NOT NULL, UNIQUE(company_id,id));
      CREATE TABLE public.plant_production_lines(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid NOT NULL, is_active boolean NOT NULL, UNIQUE(company_id,plant_id,id));
      CREATE TABLE public.code_generation_batches(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid, production_line_id uuid, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.labels_units(id uuid PRIMARY KEY, company_id uuid NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.boxes(id uuid PRIMARY KEY, company_id uuid NOT NULL, generation_batch_id uuid, sscc text);
      CREATE TABLE public.cartons(id uuid PRIMARY KEY, company_id uuid NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.pallets(id uuid PRIMARY KEY, company_id uuid NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.aggregation_sessions(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid, production_line_id uuid, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.aggregation_scan_events(id uuid PRIMARY KEY, company_id uuid NOT NULL, session_id uuid NOT NULL);
      CREATE TABLE public.shipments(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid, production_line_id uuid, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.shipment_pallets(id uuid PRIMARY KEY, company_id uuid NOT NULL, shipment_id uuid NOT NULL);
      CREATE TABLE public.traceability_events(id uuid PRIMARY KEY, company_id uuid NOT NULL, event_type text, production_line_id uuid, payload jsonb NOT NULL);
      CREATE TABLE public.print_manifests(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid, production_line_id uuid, generation_batch_id uuid, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.print_manifest_events(id uuid PRIMARY KEY, company_id uuid NOT NULL, manifest_id uuid NOT NULL);
      CREATE TABLE public.audit_logs(id uuid PRIMARY KEY, action text NOT NULL);
      CREATE FUNCTION public.prevent_audit_log_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'PHASE-9: Audit logs are immutable.'; END $$;
      CREATE TRIGGER audit_logs_prevent_update BEFORE UPDATE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_update();
      INSERT INTO companies VALUES ('${company}'),('${otherCompany}');
      INSERT INTO plants VALUES ('${plant}','${company}','active'),('${otherPlant}','${company}','active');
      INSERT INTO plants VALUES ('00000000-0000-4000-8000-000000000a0d','${otherCompany}','active');
      INSERT INTO plant_production_lines VALUES ('${line}','${company}','${plant}',true),('${otherLine}','${company}','${otherPlant}',true);
      INSERT INTO plant_production_lines VALUES ('00000000-0000-4000-8000-000000000a0e','${otherCompany}','00000000-0000-4000-8000-000000000a0d',true);
      INSERT INTO labels_units(id,company_id,generation_batch_id) VALUES ('${legacyUnit}','${company}',NULL);
      INSERT INTO audit_logs VALUES ('${legacyAudit}','legacy.action');
    `);
    legacyAuditSnapshot = (await db.query('SELECT * FROM public.audit_logs WHERE id=$1', [legacyAudit])).rows[0] as Record<string, unknown>;
    await db.exec(readFileSync('supabase/migrations/20270117010000_phase52_shared_operational_context.sql', 'utf8'));
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('preserves historical records and leaves immutable audit protection in place', async () => {
    const audit = (await db.query('SELECT * FROM public.audit_logs WHERE id=$1', [legacyAudit])).rows[0];
    const unit = (await db.query('SELECT plant_id,production_line_id FROM public.labels_units WHERE id=$1', [legacyUnit])).rows[0];
    expect(audit).toEqual(legacyAuditSnapshot);
    expect(unit).toEqual({ plant_id: null, production_line_id: null });
    await expect(db.query("UPDATE public.audit_logs SET action='changed' WHERE id=$1", [legacyAudit])).rejects.toThrow('PHASE-9: Audit logs are immutable.');
  });

  it('inherits the generation batch context for new unit, box, carton and pallet rows', async () => {
    await db.query('INSERT INTO public.code_generation_batches(id,company_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)', [generationBatch,company,plant,line]);
    for (const table of ['labels_units','boxes','cartons','pallets']) {
      const id = crypto.randomUUID();
      await db.query(`INSERT INTO public.${table}(id,company_id,generation_batch_id) VALUES ($1,$2,$3)`, [id,company,generationBatch]);
      const row = (await db.query(`SELECT plant_id,production_line_id FROM public.${table} WHERE id=$1`, [id])).rows[0];
      expect(row).toEqual({ plant_id: plant, production_line_id: line });
    }
  });

  it('inherits context for aggregation scans, shipment pallets and print events', async () => {
    await db.query('INSERT INTO public.aggregation_sessions(id,company_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)', [session,company,plant,line]);
    const scanId = crypto.randomUUID();
    await db.query('INSERT INTO public.aggregation_scan_events(id,company_id,session_id) VALUES ($1,$2,$3)', [scanId,company,session]);
    const scan = (await db.query('SELECT plant_id,production_line_id FROM public.aggregation_scan_events WHERE id=$1', [scanId])).rows[0];
    expect(scan).toEqual({ plant_id: plant, production_line_id: line });

    await db.query('INSERT INTO public.shipments(id,company_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)', [shipment,company,plant,line]);
    const linkId = crypto.randomUUID();
    await db.query('INSERT INTO public.shipment_pallets(id,company_id,shipment_id) VALUES ($1,$2,$3)', [linkId,company,shipment]);
    const link = (await db.query('SELECT plant_id,production_line_id FROM public.shipment_pallets WHERE id=$1', [linkId])).rows[0];
    expect(link).toEqual({ plant_id: plant, production_line_id: line });

    await db.query('INSERT INTO public.print_manifests(id,company_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)', [manifest,company,plant,line]);
    const eventId = crypto.randomUUID();
    await db.query('INSERT INTO public.print_manifest_events(id,company_id,manifest_id) VALUES ($1,$2,$3)', [eventId,company,manifest]);
    const event = (await db.query('SELECT plant_id,production_line_id FROM public.print_manifest_events WHERE id=$1', [eventId])).rows[0];
    expect(event).toEqual({ plant_id: plant, production_line_id: line });
  });

  it('rejects plant and line mismatches and derives trace-event plant scope', async () => {
    const batchId = crypto.randomUUID();
    await db.query('INSERT INTO public.code_generation_batches(id,company_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)', [batchId,company,plant,line]);
    const parentSscc = '100000000000000001';
    await expect(db.query('INSERT INTO public.boxes(id,company_id,generation_batch_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4,$5)', [crypto.randomUUID(),company,batchId,otherPlant,otherLine])).rejects.toThrow('OPERATIONAL_CONTEXT_SCOPE_MISMATCH');
    await db.query('INSERT INTO public.boxes(id,company_id,generation_batch_id,sscc) VALUES ($1,$2,$3,$4)', [crypto.randomUUID(),company,batchId,parentSscc]);
    const eventId = crypto.randomUUID();
    await db.query('INSERT INTO public.traceability_events(id,company_id,production_line_id,payload) VALUES ($1,$2,$3,$4)', [eventId,company,line,{}]);
    const event = (await db.query('SELECT plant_id,production_line_id FROM public.traceability_events WHERE id=$1', [eventId])).rows[0];
    expect(event).toEqual({ plant_id: plant, production_line_id: line });
    const aggregationEventId = crypto.randomUUID();
    await db.query(
      "INSERT INTO public.traceability_events(id,company_id,event_type,payload) VALUES ($1,$2,'aggregation',$3)",
      [aggregationEventId,company,{ 'rxtrace:plantId': plant, 'rxtrace:parentLevel': 'box', 'rxtrace:parentCode': parentSscc }],
    );
    const aggregationEvent = (await db.query('SELECT plant_id,production_line_id FROM public.traceability_events WHERE id=$1', [aggregationEventId])).rows[0];
    expect(aggregationEvent).toEqual({ plant_id: plant, production_line_id: line });
    await expect(db.query('INSERT INTO public.traceability_events(id,company_id,production_line_id,payload) VALUES ($1,$2,$3,$4)', [crypto.randomUUID(),otherCompany,line,{}])).rejects.toThrow('OPERATIONAL_CONTEXT_SCOPE_MISMATCH');
  });
});
