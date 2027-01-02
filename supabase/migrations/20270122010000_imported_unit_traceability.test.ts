import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPrintBatchRows } from '@/lib/printCenter/batchRows';
import { validateGeneratedLabel } from '@/lib/printCenter/selection';

const company = '00000000-0000-4000-8000-000000000101';
const otherCompany = '00000000-0000-4000-8000-000000000112';
const plant = '00000000-0000-4000-8000-000000000102';
const line = '00000000-0000-4000-8000-000000000103';
const session = '00000000-0000-4000-8000-000000000104';
const otherSession = '00000000-0000-4000-8000-000000000105';
const master = '00000000-0000-4000-8000-000000000106';
const batch = '00000000-0000-4000-8000-000000000107';
const packagingBatch = '00000000-0000-4000-8000-000000000109';
const actor = '00000000-0000-4000-8000-000000000110';
const reusedPalletSession = '00000000-0000-4000-8000-000000000113';
const partialMultiSession = '00000000-0000-4000-8000-000000000114';

function validSscc(body17: string) {
  const total = body17.split('').reverse().reduce((sum, char, index) => sum + Number(char) * (index % 2 === 0 ? 3 : 1), 0);
  return `${body17}${(10 - (total % 10)) % 10}`;
}

describe('imported unit traceability migration', () => {
  let db: PGlite;
  async function applyMigration(path: string) {
    try { await db.exec(readFileSync(path, 'utf8')); }
    catch (error) { throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  async function createImportedLabels(sessionId: string, prefix: string, count: number, boxId: string | null = null) {
    const batchId = (await db.query<any>('SELECT gen_random_uuid() AS id')).rows[0].id;
    await db.query(`INSERT INTO public.erp_import_sessions(id,company_id,actor,import_type,idempotency_key,request_hash,status)
      VALUES ($1,$2,NULL,'unit',$3,'snapshot-test','completed')`, [sessionId, company, `snapshot-${sessionId}`]);
    await db.query(`INSERT INTO public.code_generation_batches(
        id,company_id,batch_no,generation_family,source,status,batch_kind,import_session_id,unit_sku_master_id,
        sku_code_snapshot,gtin_snapshot,product_batch_snapshot,code_mode,symbol_type,requested_qty,generated_qty,
        request_id,plant_id,production_line_id
      ) VALUES ($1,$2,$3,'UNIT','ERP','SUCCESS','imported',$4,$5,'SKU-1','09506000134352','LOT-1','GS1','DATAMATRIX',$6,$6,$7,$8,$9)`,
      [batchId, company, `SNAPSHOT-${prefix}`, sessionId, master, count, `snapshot-import:${sessionId}`, plant, line]);
    const ids: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const id = (await db.query<any>('SELECT gen_random_uuid() AS id')).rows[0].id as string;
      const serial = `${prefix}-${index}`;
      const payload = `(01)09506000134352(17)280101(10)LOT-1\u001d(21)${serial}`;
      await db.query(`INSERT INTO public.labels_units(
          id,company_id,generation_batch_id,unit_sku_master_id,gtin,batch,mfd,expiry,mrp,serial,payload,gs1_payload,
          plant_id,production_line_id,import_session_id,box_id
        ) VALUES ($1,$2,$3,$4,'09506000134352','LOT-1','2027-01-01','2028-01-01',12.50,$5,$6,$6,$7,$8,$9,$10)`,
        [id, company, batchId, master, serial, payload, plant, line, sessionId, boxId]);
      ids.push(id);
    }
    return ids;
  }
  async function insertSnapshotShipment(shipmentNumber: string, unitIds: string[], shipmentCompany = company) {
    const content = { pallets: [{ cartons: [{ boxes: [{ unitIds }] }] }] };
    return (await db.query<any>(`INSERT INTO public.shipments(
      company_id,plant_id,production_line_id,shipment_number,request_id,request_hash,destination_name,created_by,content_snapshot
    ) VALUES ($1,$2,$3,$4,$5,$6,'Warehouse',$7,$8::jsonb) RETURNING id`,
      [shipmentCompany, plant, line, shipmentNumber, `request-${shipmentNumber}`, `hash-${shipmentNumber}`, actor, JSON.stringify(content)])).rows[0].id as string;
  }
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.companies(id uuid PRIMARY KEY, company_name text);
      CREATE TABLE public.plants(id uuid PRIMARY KEY, company_id uuid NOT NULL, name text, status text NOT NULL DEFAULT 'active', street_address text, city_state text, UNIQUE(company_id,id));
      CREATE TABLE public.plant_production_lines(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid NOT NULL, name text, is_active boolean NOT NULL DEFAULT true, UNIQUE(company_id,plant_id,id));
      -- Model the shipments table as it exists before Phase 2 adds trace events.
      -- Phase 2 intentionally leaves an existing table in place.
      CREATE TABLE public.shipments(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, plant_id uuid,
        production_line_id uuid, shipment_number text NOT NULL, request_id text NOT NULL,
        request_hash text NOT NULL, destination_name text NOT NULL, destination_gln text,
        country_code text, profile_key text, status text NOT NULL DEFAULT 'draft', created_by uuid NOT NULL,
        dispatched_at timestamptz, received_at timestamptz, received_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,id), UNIQUE(company_id,shipment_number), UNIQUE(company_id,request_id)
      );
      CREATE TABLE public.shipment_pallets(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, shipment_id uuid NOT NULL,
        pallet_id uuid NOT NULL, added_at timestamptz NOT NULL DEFAULT now(), released_at timestamptz,
        UNIQUE(company_id,shipment_id,pallet_id), FOREIGN KEY(company_id,shipment_id) REFERENCES public.shipments(company_id,id)
      );
      CREATE UNIQUE INDEX shipment_pallets_company_active_pallet_key ON public.shipment_pallets(company_id,pallet_id) WHERE released_at IS NULL;
      CREATE TABLE public.erp_import_sessions(id uuid PRIMARY KEY, company_id uuid NOT NULL, actor uuid, import_type text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, status text NOT NULL, result_json jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,import_type,idempotency_key));
      CREATE TABLE public.skus(id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_code text NOT NULL, sku_name text);
      CREATE TABLE public.unit_sku_master(id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_code text NOT NULL, gtin text NOT NULL, batch text NOT NULL, expiry date NOT NULL, mfd date NOT NULL, mrp numeric(10,2) NOT NULL, deleted_at timestamptz);
      CREATE TYPE public.code_mode_enum AS ENUM ('GS1','PIC');
      CREATE TABLE public.code_generation_batches(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, batch_no text NOT NULL, generation_family text NOT NULL,
        source text NOT NULL, status text NOT NULL, unit_sku_master_id uuid, sku_id uuid, sku_code_snapshot text NOT NULL,
        gtin_snapshot text, product_batch_snapshot text, code_mode public.code_mode_enum, symbol_type text,
        requested_qty integer NOT NULL, generated_qty integer NOT NULL DEFAULT 0, failed_qty integer NOT NULL DEFAULT 0,
        request_id text, created_by uuid, meta jsonb NOT NULL DEFAULT '{}'::jsonb, plant_id uuid, production_line_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.labels_units(
        id uuid PRIMARY KEY, company_id uuid NOT NULL, generation_batch_id uuid, unit_sku_master_id uuid,
        sku_id uuid, gtin text NOT NULL, batch text NOT NULL, mfd date NOT NULL, expiry date NOT NULL,
        mrp numeric(10,2) NOT NULL, serial text NOT NULL, payload text NOT NULL, gs1_payload text NOT NULL,
        plant_id uuid, production_line_id uuid, box_id uuid
      );
      CREATE TABLE public.boxes(id uuid PRIMARY KEY, company_id uuid NOT NULL, carton_id uuid, pallet_id uuid, sku_id uuid, unit_sku_master_id uuid, sscc text NOT NULL, sscc_with_ai text, generation_batch_id uuid, meta jsonb NOT NULL DEFAULT '{}'::jsonb);
      CREATE TABLE public.cartons(id uuid PRIMARY KEY, company_id uuid NOT NULL, pallet_id uuid, sku_id uuid, unit_sku_master_id uuid, sscc text NOT NULL, sscc_with_ai text, generation_batch_id uuid, meta jsonb NOT NULL DEFAULT '{}'::jsonb);
      CREATE TABLE public.pallets(id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_id uuid, unit_sku_master_id uuid, sscc text NOT NULL, sscc_with_ai text, generation_batch_id uuid, meta jsonb NOT NULL DEFAULT '{}'::jsonb);
      CREATE TABLE public.aggregation_sessions(id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid, parent_level text NOT NULL, parent_code text NOT NULL, status text NOT NULL DEFAULT 'open', expected_child_count integer, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id));
      CREATE TABLE public.aggregation_scan_events(id uuid PRIMARY KEY, company_id uuid NOT NULL, session_id uuid, scan_status text NOT NULL);
      CREATE TABLE public.print_manifests(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, plant_id uuid,
        generation_batch_id uuid, format text NOT NULL, item_count integer NOT NULL, checksum_sha256 text,
        status text NOT NULL DEFAULT 'prepared', printer_name text, requested_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.phase44_audit_events(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, actor text NOT NULL,
        actor_user_id uuid, actor_role text, action text NOT NULL, status text NOT NULL,
        integration_system text, resource_type text, resource_id text, previous_state jsonb,
        new_state jsonb, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, search_text text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.companies VALUES ('${company}','RxTrace Co');
      INSERT INTO public.companies VALUES ('${otherCompany}','Other Co');
      INSERT INTO public.plants(id,company_id,name,street_address,city_state) VALUES ('${plant}','${company}','Plant 1','Factory Road','Nairobi');
      INSERT INTO public.plant_production_lines(id,company_id,plant_id,name) VALUES ('${line}','${company}','${plant}','Line A');
      INSERT INTO public.skus VALUES ('00000000-0000-4000-8000-000000000111','${company}','SKU-1','Imported Product');
      INSERT INTO public.erp_import_sessions(id,company_id,actor,import_type,idempotency_key,request_hash,status) VALUES ('${session}','${company}',NULL,'unit','request-1','hash','completed');
      INSERT INTO public.erp_import_sessions(id,company_id,actor,import_type,idempotency_key,request_hash,status) VALUES ('${otherSession}','${company}',NULL,'unit','request-2','hash','completed');
      INSERT INTO public.unit_sku_master VALUES ('${master}','${company}','SKU-1','09506000134352','LOT-1','2028-01-01','2027-01-01',12.50,NULL);
      INSERT INTO public.code_generation_batches(id,company_id,batch_no,generation_family,source,status,unit_sku_master_id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot,code_mode,symbol_type,requested_qty,generated_qty,request_id,meta,plant_id,production_line_id)
        VALUES ('${batch}','${company}','ERP-1','UNIT','ERP','SUCCESS','${master}','SKU-1','09506000134352','LOT-1','GS1','DATAMATRIX',5,5,'erp-import:${session}:${master}','{}','${plant}','${line}');
    `);
    await applyMigration('supabase/migrations/20261229010000_phase2_shipments_trace_events.sql');
    await db.query('SELECT status FROM public.shipments LIMIT 0');
    await applyMigration('supabase/migrations/20270119010000_shipment_manifests_and_atomic_content.sql');
    await applyMigration('supabase/migrations/20261231010000_phase32_packaging_audit.sql');
    await db.exec('DROP FUNCTION IF EXISTS public.phase0_aggregate(uuid,text,text,text[])');
    await applyMigration('supabase/migrations/20270120030000_restore_phase0_aggregate.sql');
    await applyMigration('supabase/migrations/20270120040000_fix_aggregation_expiry_type.sql');
    await applyMigration('supabase/migrations/20270122010000_imported_unit_traceability.sql');
    await applyMigration('supabase/migrations/20270123010000_erp_import_history_archive.sql');
    await db.query("UPDATE public.code_generation_batches SET batch_kind='imported', import_session_id=$1 WHERE id=$2", [session, batch]);
  }, 30000);
  afterAll(async () => { await db?.close(); });

  it('records five original accepted serials against their exact session, master, batch and operational scope', async () => {
    for (let index = 1; index <= 5; index += 1) {
      const serial = `TRUST-${index}`;
      const payload = `(01)09506000134352(17)280101(10)LOT-1\u001d(21)${serial}`;
      await db.query(`INSERT INTO public.labels_units(id,company_id,generation_batch_id,unit_sku_master_id,gtin,batch,mfd,expiry,mrp,serial,payload,gs1_payload,plant_id,production_line_id,import_session_id)
        VALUES (gen_random_uuid(),$1,$2,$3,'09506000134352','LOT-1','2027-01-01','2028-01-01',12.50,$4,$5,$5,$6,$7,$8)`, [company, batch, master, serial, payload, plant, line, session]);
    }
    const saved = await db.query<any>(`SELECT count(*)::int AS count, min(serial) AS first_serial, max(serial) AS last_serial,
      bool_and(company_id=$1 AND import_session_id=$2 AND generation_batch_id=$3 AND unit_sku_master_id=$4 AND plant_id=$5 AND production_line_id=$6) AS exact_scope,
      bool_and(gtin='09506000134352' AND batch='LOT-1' AND mfd='2027-01-01' AND expiry='2028-01-01' AND mrp=12.50) AS exact_master_metadata,
      bool_and(payload LIKE '%' || serial) AS original_payload
      FROM public.erp_import_session_labels`, [company, session, batch, master, plant, line]);
    expect(saved.rows[0]).toEqual({ count: 5, first_serial: 'TRUST-1', last_serial: 'TRUST-5', exact_scope: true, exact_master_metadata: true, original_payload: true });
  });

  it('refuses to archive the five saved units until every accepted unit belongs to a shipment', async () => {
    await expect(db.query('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4)', [company, session, 'archive', actor]))
      .rejects.toThrow(/IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS/);
    const state = await db.query<any>('SELECT archived_at FROM public.erp_import_sessions WHERE id=$1', [session]);
    expect(state.rows[0].archived_at).toBeNull();
  });

  it('prints imported DataMatrix identifiers, aggregates them through SSCC levels, and ships and receives the same units', async () => {
    const boxSscc = validSscc('00012345678901234');
    const cartonSscc = validSscc('00012345678901235');
    const palletSscc = validSscc('00012345678901236');
    await db.query(`INSERT INTO public.code_generation_batches(id,company_id,batch_no,generation_family,source,status,batch_kind,unit_sku_master_id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot,code_mode,symbol_type,requested_qty,generated_qty,request_id,plant_id,production_line_id)
      VALUES ($1,$2,'SSCC-1','SSCC','MANUAL','SUCCESS','generated',$3,'SKU-1','09506000134352','LOT-1','GS1','QR',3,3,'sscc-e2e',$4,$5)`, [packagingBatch, company, master, plant, line]);
    const boxId = '00000000-0000-4000-8000-000000000201';
    const cartonId = '00000000-0000-4000-8000-000000000202';
    const palletId = '00000000-0000-4000-8000-000000000203';
    await db.query(`INSERT INTO public.boxes(id,company_id,unit_sku_master_id,sscc,sscc_with_ai,generation_batch_id) VALUES ($1,$2,$3,$4,$5,$6)`, [boxId, company, master, boxSscc, `(00)${boxSscc}`, packagingBatch]);
    await db.query(`INSERT INTO public.cartons(id,company_id,unit_sku_master_id,sscc,sscc_with_ai,generation_batch_id) VALUES ($1,$2,$3,$4,$5,$6)`, [cartonId, company, master, cartonSscc, `(00)${cartonSscc}`, packagingBatch]);
    await db.query(`INSERT INTO public.pallets(id,company_id,unit_sku_master_id,sscc,sscc_with_ai,generation_batch_id) VALUES ($1,$2,$3,$4,$5,$6)`, [palletId, company, master, palletSscc, `(00)${palletSscc}`, packagingBatch]);

    const labels = await db.query<any>(`SELECT id,serial,payload FROM public.labels_units WHERE company_id=$1 AND import_session_id=$2 ORDER BY serial`, [company, session]);
    expect(labels.rows).toHaveLength(5);
    expect(labels.rows.every((item: any) => validateGeneratedLabel({ level: 'unit', payload: item.payload, serial: item.serial }).ok)).toBe(true);
    const printRows = buildPrintBatchRows(
      [{ id: batch, generation_family: 'UNIT', source: 'ERP', batch_kind: 'imported', import_session_id: session, plant_id: plant, production_line_id: line, sku_code_snapshot: 'SKU-1', gtin_snapshot: '09506000134352', product_batch_snapshot: 'LOT-1', created_at: '2027-01-02T00:00:00Z' }],
      new Map([[`${batch}:unit`, labels.rows.length]]), new Map(), new Map(), new Map(),
    );
    expect(printRows[0]).toMatchObject({ batch_kind: 'imported', import_session_id: session, available_quantity: 5 });

    const unitAgg = await db.query<any>(`SELECT public.phase1_aggregate_with_event($1,'unit',$2,$3,'ADD',NULL,'import-e2e-units',$4,$5,$6,$7) AS result`, [company, boxSscc, labels.rows.map((row: any) => row.serial), actor, 'device-1', plant, '2027-01-02T10:00:00Z']);
    expect(unitAgg.rows[0].result).toMatchObject({ duplicate: false, child_count: 5 });
    const boxAgg = await db.query<any>(`SELECT public.phase1_aggregate_with_event($1,'box',$2,$3,'ADD',NULL,'import-e2e-box',$4,$5,$6,$7) AS result`, [company, cartonSscc, [boxSscc], actor, 'device-1', plant, '2027-01-02T10:01:00Z']);
    expect(boxAgg.rows[0].result).toMatchObject({ duplicate: false, child_count: 1 });
    const cartonAgg = await db.query<any>(`SELECT public.phase1_aggregate_with_event($1,'carton',$2,$3,'ADD',NULL,'import-e2e-carton',$4,$5,$6,$7) AS result`, [company, palletSscc, [cartonSscc], actor, 'device-1', plant, '2027-01-02T10:02:00Z']);
    expect(cartonAgg.rows[0].result).toMatchObject({ duplicate: false, child_count: 1 });

    const unitIds = labels.rows.map((row: any) => row.id);
    const content = { version: 1, shipment: { number: '', date: '2027-01-02', status: 'draft' }, counts: { pallets: 1, cartons: 1, boxes: 1, units: unitIds.length }, pallets: [{ id: palletId, cartons: [{ id: cartonId, boxes: [{ id: boxId, unitIds }] }] }] };
    const shipment = await db.query<any>('SELECT public.create_shipment_with_pallets($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result', [company, plant, line, 'imported-shipment-e2e', 'imported-shipment-hash', 'Warehouse', null, 'Dock Road', 'INV-1', 'PO-1', '2027-01-02', null, null, actor, [palletId], content]);
    const shipmentId = shipment.rows[0].result.shipment.id;
    expect(shipment.rows[0].result.shipment.content_snapshot.pallets[0].cartons[0].boxes[0].unitIds).toEqual(unitIds);
    await db.query('SELECT public.transition_shipment_with_event($1,$2,$3,$4,$5::jsonb,$6,$7)', [company, shipmentId, 'dispatch', 'imported-shipment-dispatch', { type: 'dispatch' }, actor, '2027-01-02T11:00:00Z']);
    await db.query('SELECT public.transition_shipment_with_event($1,$2,$3,$4,$5::jsonb,$6,$7)', [company, shipmentId, 'receive', 'imported-shipment-receive', { type: 'receive' }, actor, '2027-01-02T12:00:00Z']);
    const received = await db.query<any>(`SELECT s.status,s.content_snapshot->'counts'->>'units' AS unit_count,
      count(DISTINCT i.label_unit_id)::int AS imported_labels
      FROM public.shipments s JOIN public.shipment_pallets sp ON sp.shipment_id=s.id
      JOIN public.pallets p ON p.id=sp.pallet_id
      JOIN public.cartons c ON c.pallet_id=p.id JOIN public.boxes b ON b.carton_id=c.id
      JOIN public.labels_units u ON u.box_id=b.id
      JOIN public.erp_import_session_labels i ON i.label_unit_id=u.id AND i.company_id=u.company_id
      WHERE s.id=$1 GROUP BY s.id`, [shipmentId]);
    expect(received.rows).toEqual([{ status: 'received', unit_count: '5', imported_labels: 5 }]);
  });

  it('does not count a new unit added to a released pallet as shipped by its old snapshot', async () => {
    const boxId = '00000000-0000-4000-8000-000000000201';
    const [newUnitId] = await createImportedLabels(reusedPalletSession, 'REUSED-PALLET', 1, boxId);
    const released = await db.query<any>(`SELECT count(*)::int AS count FROM public.shipment_pallets sp
      JOIN public.shipments s ON s.company_id=sp.company_id AND s.id=sp.shipment_id
      WHERE sp.company_id=$1 AND s.status='received' AND sp.released_at IS NOT NULL`, [company]);
    expect(released.rows[0].count).toBe(1);

    // A snapshot in another tenant must not be evidence for this company's import.
    await insertSnapshotShipment('other-company-reused-unit', [newUnitId], otherCompany);
    await expect(db.query('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4)', [company, reusedPalletSession, 'archive', actor]))
      .rejects.toThrow(/IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS/);
    const state = await db.query<any>(`SELECT s.archived_at,
      (SELECT count(*)::int FROM public.phase44_audit_events a WHERE a.resource_id=s.id::text) AS audit_count
      FROM public.erp_import_sessions s WHERE s.company_id=$1 AND s.id=$2`, [company, reusedPalletSession]);
    expect(state.rows[0]).toEqual({ archived_at: null, audit_count: 0 });
  });

  it('requires every imported unit across partial shipment snapshots before atomic archive', async () => {
    const ids = await createImportedLabels(partialMultiSession, 'MULTI-SHIPMENT', 3);
    await insertSnapshotShipment('multi-import-partial-1', ids.slice(0, 2));
    await expect(db.query('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4)', [company, partialMultiSession, 'archive', actor]))
      .rejects.toThrow(/IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS/);
    const stillActive = await db.query<any>(`SELECT archived_at,
      (SELECT count(*)::int FROM public.phase44_audit_events WHERE resource_id=$2::text) AS audit_count
      FROM public.erp_import_sessions WHERE company_id=$1 AND id=$2::uuid`, [company, partialMultiSession]);
    expect(stillActive.rows[0]).toEqual({ archived_at: null, audit_count: 0 });

    await insertSnapshotShipment('multi-import-partial-2', ids.slice(2));
    const archived = await db.query<any>('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4) AS result', [company, partialMultiSession, 'archive', actor]);
    expect(archived.rows[0].result).toMatchObject({ session_id: partialMultiSession, archived: true, accepted_count: 3, assigned_count: 3 });
    const archiveAudit = await db.query<any>(`SELECT count(*)::int AS count, max((metadata->>'assigned_count')::int) AS assigned
      FROM public.phase44_audit_events WHERE company_id=$1 AND resource_id=$2`, [company, partialMultiSession]);
    expect(archiveAudit.rows[0]).toEqual({ count: 1, assigned: 3 });
  });

  it('archives and restores the completed import without deleting serials, shipment links or audit history', async () => {
    const archived = await db.query<any>('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4) AS result', [company, session, 'archive', actor]);
    expect(archived.rows[0].result).toMatchObject({ session_id: session, archived: true, accepted_count: 5, assigned_count: 5 });
    const preserved = await db.query<any>(`SELECT count(DISTINCT imported.label_unit_id)::int AS labels,
      count(DISTINCT shipment_pallet.id)::int AS shipment_links, max(s.archived_at) IS NOT NULL AS archived
      FROM public.erp_import_session_labels imported
      JOIN public.labels_units unit ON unit.id=imported.label_unit_id AND unit.company_id=imported.company_id
      JOIN public.boxes box ON box.id=unit.box_id AND box.company_id=unit.company_id
      JOIN public.cartons carton ON carton.id=box.carton_id AND carton.company_id=box.company_id
      JOIN public.shipment_pallets shipment_pallet ON shipment_pallet.pallet_id=carton.pallet_id AND shipment_pallet.company_id=carton.company_id
      JOIN public.erp_import_sessions s ON s.id=imported.import_session_id AND s.company_id=imported.company_id
      WHERE imported.company_id=$1 AND imported.import_session_id=$2`, [company, session]);
    expect(preserved.rows[0]).toEqual({ labels: 5, shipment_links: 1, archived: true });
    const restored = await db.query<any>('SELECT public.phase_set_erp_import_archive_state($1,$2,$3,$4) AS result', [company, session, 'restore', actor]);
    expect(restored.rows[0].result).toMatchObject({ session_id: session, archived: false });
    const audit = await db.query<any>('SELECT action FROM public.phase44_audit_events WHERE resource_id=$1 ORDER BY created_at,id', [session]);
    expect(audit.rows.map((row: any) => row.action)).toEqual(['ERP_IMPORT_ARCHIVED', 'ERP_IMPORT_RESTORED']);
    const stillSaved = await db.query<any>('SELECT count(*)::int AS count FROM public.erp_import_session_labels WHERE company_id=$1 AND import_session_id=$2', [company, session]);
    expect(stillSaved.rows[0].count).toBe(5);
  });

  it('rejects mismatched import sessions and prevents accepted serial or snapshot edits', async () => {
    await expect(db.query(`INSERT INTO public.labels_units(id,company_id,generation_batch_id,unit_sku_master_id,gtin,batch,mfd,expiry,mrp,serial,payload,gs1_payload,plant_id,production_line_id,import_session_id)
      VALUES (gen_random_uuid(),$1,$2,$3,'09506000134352','LOT-1','2027-01-01','2028-01-01',12.50,'WRONG-SESSION','payload','payload',$4,$5,$6)`, [company, batch, master, plant, line, otherSession])).rejects.toThrow(/IMPORTED_UNIT_BATCH_MISMATCH/);
    await expect(db.query("UPDATE public.labels_units SET serial='CHANGED' WHERE serial='TRUST-1'")).rejects.toThrow(/IMPORTED_UNIT_IDENTIFIER_IS_IMMUTABLE/);
    await expect(db.query("UPDATE public.labels_units SET mrp=19.99 WHERE serial='TRUST-1'")).rejects.toThrow(/IMPORTED_UNIT_IDENTIFIER_IS_IMMUTABLE/);
    await expect(db.query("UPDATE public.erp_import_session_labels SET serial='CHANGED' WHERE serial='TRUST-2'")).rejects.toThrow(/ERP_IMPORT_ACCEPTED_LABELS_ARE_IMMUTABLE/);
    await expect(db.query("DELETE FROM public.erp_import_session_labels WHERE serial='TRUST-3'")).rejects.toThrow(/ERP_IMPORT_ACCEPTED_LABELS_ARE_IMMUTABLE/);
  });

  it('links legacy records only when their original session explicitly lists the serial as accepted', async () => {
    await db.query(`UPDATE public.erp_import_sessions SET result_json=$1::jsonb WHERE id=$2`, [JSON.stringify({ row_results: [
      { serial: 'LEGACY-1', status: 'accepted' },
      { serial: 'NOT-ACCEPTED', status: 'duplicate' },
    ] }), otherSession]);
    await db.query(`INSERT INTO public.labels_units(id,company_id,unit_sku_master_id,gtin,batch,mfd,expiry,mrp,serial,payload,gs1_payload)
      VALUES (gen_random_uuid(),$1,$2,'09506000134352','LOT-1','2027-01-01','2028-01-01',12.50,'LEGACY-1','original-payload','original-payload'),
             (gen_random_uuid(),$1,$2,'09506000134352','LOT-1','2027-01-01','2028-01-01',12.50,'UNVERIFIED','original-payload','original-payload')`, [company, master]);
    const linked = await db.query<any>('SELECT public.phase_link_verified_legacy_erp_import($1,$2,$3,$4,$5) AS result', [company, otherSession, plant, line, '00000000-0000-4000-8000-000000000108']);
    expect(linked.rows[0].result).toMatchObject({ duplicate: false, linked_count: 1, session_id: otherSession });
    const rows = await db.query<any>(`SELECT serial,import_session_id,generation_batch_id,plant_id,production_line_id FROM public.labels_units WHERE serial IN ('LEGACY-1','UNVERIFIED') ORDER BY serial`);
    expect(rows.rows[0]).toMatchObject({ serial: 'LEGACY-1', import_session_id: otherSession, plant_id: plant, production_line_id: line });
    expect(rows.rows[0].generation_batch_id).toBeTruthy();
    expect(rows.rows[1]).toMatchObject({ serial: 'UNVERIFIED', import_session_id: null, generation_batch_id: null });
    const replay = await db.query<any>('SELECT public.phase_link_verified_legacy_erp_import($1,$2,$3,$4,$5) AS result', [company, otherSession, plant, line, '00000000-0000-4000-8000-000000000108']);
    expect(replay.rows[0].result).toMatchObject({ duplicate: true, linked_count: 1 });
  });
});
