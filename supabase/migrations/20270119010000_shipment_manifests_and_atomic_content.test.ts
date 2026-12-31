import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const company = '00000000-0000-4000-8000-000000000101';
const otherCompany = '00000000-0000-4000-8000-000000000102';
const plant = '00000000-0000-4000-8000-000000000201';
const line = '00000000-0000-4000-8000-000000000301';
const actor = '00000000-0000-4000-8000-000000000401';
const palletA = '00000000-0000-4000-8000-000000000501';
const palletB = '00000000-0000-4000-8000-000000000502';
const palletC = '00000000-0000-4000-8000-000000000503';
const foreignPallet = '00000000-0000-4000-8000-000000000504';
const palletD = '00000000-0000-4000-8000-000000000505';
const palletE = '00000000-0000-4000-8000-000000000506';
const palletF = '00000000-0000-4000-8000-000000000507';
const palletG = '00000000-0000-4000-8000-000000000508';
const palletH = '00000000-0000-4000-8000-000000000509';
const legacyShipment = '00000000-0000-4000-8000-000000000701';
const legacyCarton = '00000000-0000-4000-8000-000000000702';
const legacyBox = '00000000-0000-4000-8000-000000000703';
const legacyUnit = '00000000-0000-4000-8000-000000000704';
const sku = '00000000-0000-4000-8000-000000000705';
const cartonA = '00000000-0000-4000-8000-000000000711';
const cartonB = '00000000-0000-4000-8000-000000000712';
const cartonC = '00000000-0000-4000-8000-000000000713';
const cartonE = '00000000-0000-4000-8000-000000000715';
const cartonF = '00000000-0000-4000-8000-000000000716';
const cartonG = '00000000-0000-4000-8000-000000000717';
const cartonH = '00000000-0000-4000-8000-000000000718';
const boxA = '00000000-0000-4000-8000-000000000721';
const boxB = '00000000-0000-4000-8000-000000000722';
const boxC = '00000000-0000-4000-8000-000000000723';
const boxE = '00000000-0000-4000-8000-000000000725';
const boxF = '00000000-0000-4000-8000-000000000726';
const boxG = '00000000-0000-4000-8000-000000000727';
const boxH = '00000000-0000-4000-8000-000000000728';
const unitA = '00000000-0000-4000-8000-000000000731';
const unitB = '00000000-0000-4000-8000-000000000732';
const unitC = '00000000-0000-4000-8000-000000000733';
const unitE = '00000000-0000-4000-8000-000000000735';
const unitF = '00000000-0000-4000-8000-000000000736';
const unitG = '00000000-0000-4000-8000-000000000737';
const unitH = '00000000-0000-4000-8000-000000000738';
let db: PGlite;

async function buildSnapshot(palletIds: string[]) {
  const result = await db.query<any>(`SELECT p.id::text AS pallet_id, c.id::text AS carton_id, b.id::text AS box_id, u.id::text AS unit_id
    FROM public.pallets AS p
    LEFT JOIN public.cartons AS c ON c.company_id = p.company_id AND c.pallet_id = p.id
    LEFT JOIN public.boxes AS b ON b.company_id = c.company_id AND b.carton_id = c.id
    LEFT JOIN public.labels_units AS u ON u.company_id = b.company_id AND u.box_id = b.id
    WHERE p.company_id = $1 AND p.id = ANY($2)
    ORDER BY p.id, c.id, b.id, u.id`, [company, palletIds]);
  const byPallet = new Map<string, any>();
  for (const palletId of palletIds) byPallet.set(palletId, { id: palletId, cartons: [] });
  for (const row of result.rows) {
    if (!row.carton_id) continue;
    const pallet = byPallet.get(row.pallet_id);
    let carton = pallet.cartons.find((item: any) => item.id === row.carton_id);
    if (!carton) { carton = { id: row.carton_id, boxes: [] }; pallet.cartons.push(carton); }
    if (!row.box_id) continue;
    let box = carton.boxes.find((item: any) => item.id === row.box_id);
    if (!box) { box = { id: row.box_id, unitIds: [] }; carton.boxes.push(box); }
    if (row.unit_id) box.unitIds.push(row.unit_id);
  }
  return { version: 1, shipment: { number: '', date: '2027-01-18' }, pallets: [...byPallet.values()] };
}

async function createShipment(requestId: string, hash: string, palletIds: string[], destination = 'Warehouse', snapshot?: any) {
  const contentSnapshot = snapshot || await buildSnapshot(palletIds);
  return db.query<any>(`SELECT public.create_shipment_with_pallets($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result`, [
    company, plant, line, requestId, hash, destination, null, 'Dock Road', 'INV-1', 'PO-1', '2027-01-18', null, null, actor, palletIds, contentSnapshot,
  ]);
}

async function transitionShipment(shipmentId: string, transition: 'dispatch' | 'receive', requestId: string, eventTime: string) {
  return db.query<any>(`SELECT public.transition_shipment_with_event($1,$2,$3,$4,$5::jsonb,$6,$7) AS result`, [
    company, shipmentId, transition, requestId, { type: transition, requestId }, actor, eventTime,
  ]);
}

describe('shipment document migration against PostgreSQL', () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.companies (id uuid PRIMARY KEY, company_name text);
      CREATE TABLE public.plants (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id), name text, street_address text, city_state text, UNIQUE(company_id,id));
      CREATE TABLE public.plant_production_lines (id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid NOT NULL, name text, UNIQUE(company_id,plant_id,id));
      CREATE TABLE public.pallets (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id), sscc text NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.cartons (id uuid PRIMARY KEY, company_id uuid NOT NULL, pallet_id uuid NOT NULL, sscc text NOT NULL);
      CREATE TABLE public.boxes (id uuid PRIMARY KEY, company_id uuid NOT NULL, carton_id uuid NOT NULL, pallet_id uuid, sscc text NOT NULL);
      CREATE TABLE public.skus (id uuid PRIMARY KEY, company_id uuid NOT NULL, sku_code text, sku_name text);
      CREATE TABLE public.labels_units (id uuid PRIMARY KEY, company_id uuid NOT NULL, box_id uuid NOT NULL, sku_id uuid, gtin text, batch text, mfd text, expiry text);
      CREATE TABLE public.shipments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), plant_id uuid,
        production_line_id uuid, shipment_number text NOT NULL, request_id text NOT NULL, request_hash text NOT NULL,
        destination_name text NOT NULL, destination_gln text, country_code text, profile_key text,
        status text NOT NULL DEFAULT 'draft', created_by uuid NOT NULL, dispatched_at timestamptz, received_at timestamptz,
        received_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,id), UNIQUE(company_id,shipment_number), UNIQUE(company_id,request_id),
        FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id)
      );
      CREATE TABLE public.shipment_pallets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, shipment_id uuid NOT NULL,
        pallet_id uuid NOT NULL, added_at timestamptz NOT NULL DEFAULT now(), released_at timestamptz,
        UNIQUE(company_id,shipment_id,pallet_id), FOREIGN KEY(company_id,shipment_id) REFERENCES public.shipments(company_id,id)
      );
      CREATE UNIQUE INDEX shipment_pallets_company_active_pallet_key ON public.shipment_pallets(company_id,pallet_id) WHERE released_at IS NULL;
      CREATE TABLE public.print_manifests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), plant_id uuid,
        generation_batch_id uuid, format text NOT NULL, item_count integer NOT NULL, checksum_sha256 text,
        status text NOT NULL DEFAULT 'prepared', printer_name text, requested_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.companies VALUES ('${company}','RxTrace Co'),('${otherCompany}','Other Co');
      INSERT INTO public.plants VALUES ('${plant}','${company}','Plant 1','Factory Road','Nairobi');
      INSERT INTO public.plant_production_lines VALUES ('${line}','${company}','${plant}','Line A');
      INSERT INTO public.pallets VALUES ('${palletA}','${company}','123456789012345675','00000000-0000-4000-8000-000000000601'),('${palletB}','${company}','123456789012345705','00000000-0000-4000-8000-000000000602'),('${palletC}','${company}','123456789012345736','00000000-0000-4000-8000-000000000603'),('${foreignPallet}','${otherCompany}','123456789012345767','00000000-0000-4000-8000-000000000604'),('${palletD}','${company}','123456789012345798','00000000-0000-4000-8000-000000000605'),('${palletE}','${company}','123456789012345729','00000000-0000-4000-8000-000000000606'),('${palletF}','${company}','123456789012345750','00000000-0000-4000-8000-000000000607'),('${palletG}','${company}','123456789012345781','00000000-0000-4000-8000-000000000608'),('${palletH}','${company}','123456789012345828','00000000-0000-4000-8000-000000000609');
      INSERT INTO public.skus VALUES ('${sku}','${company}','SKU-LEGACY','Legacy Product');
      INSERT INTO public.shipments(id,company_id,plant_id,production_line_id,shipment_number,request_id,request_hash,destination_name,created_by)
        VALUES ('${legacyShipment}','${company}','${plant}','${line}','RX-20270118-000007','old-request','old-hash','Old Warehouse','${actor}');
      INSERT INTO public.shipment_pallets(company_id,shipment_id,pallet_id) VALUES ('${company}','${legacyShipment}','${palletD}');
      INSERT INTO public.cartons VALUES ('${cartonA}','${company}','${palletA}','123456789012345682'),('${cartonB}','${company}','${palletB}','123456789012345699'),('${cartonC}','${company}','${palletC}','123456789012345705'),('${legacyCarton}','${company}','${palletD}','123456789012345712'),('${cartonE}','${company}','${palletE}','123456789012345729'),('${cartonF}','${company}','${palletF}','123456789012345736'),('${cartonG}','${company}','${palletG}','123456789012345743'),('${cartonH}','${company}','${palletH}','123456789012345835');
      INSERT INTO public.boxes(id,company_id,carton_id,sscc) VALUES ('${boxA}','${company}','${cartonA}','123456789012345750'),('${boxB}','${company}','${cartonB}','123456789012345767'),('${boxC}','${company}','${cartonC}','123456789012345774'),('${legacyBox}','${company}','${legacyCarton}','123456789012345781'),('${boxE}','${company}','${cartonE}','123456789012345798'),('${boxF}','${company}','${cartonF}','123456789012345804'),('${boxG}','${company}','${cartonG}','123456789012345811'),('${boxH}','${company}','${cartonH}','123456789012345842');
      INSERT INTO public.labels_units VALUES ('${unitA}','${company}','${boxA}','${sku}','09506000134352','LOT-A','2026-01-01','2027-01-01'),('${unitB}','${company}','${boxB}','${sku}','09506000134352','LOT-B','2026-01-01','2027-01-01'),('${unitC}','${company}','${boxC}','${sku}','09506000134352','LOT-C','2026-01-01','2027-01-01'),('${legacyUnit}','${company}','${legacyBox}','${sku}','09506000134352','OLD-LOT','2026-01-01','2027-01-01'),('${unitE}','${company}','${boxE}','${sku}','09506000134352','LOT-E','2026-01-01','2027-01-01'),('${unitF}','${company}','${boxF}','${sku}','09506000134352','LOT-F','2026-01-01','2027-01-01'),('${unitG}','${company}','${boxG}','${sku}','09506000134352','LOT-G','2026-01-01','2027-01-01'),('${unitH}','${company}','${boxH}','${sku}','09506000134352','LOT-H','2026-01-01','2027-01-01');
    `);
    await db.exec(readFileSync('supabase/migrations/20261229010000_phase2_shipments_trace_events.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20270119010000_shipment_manifests_and_atomic_content.sql', 'utf8'));
  });
  afterAll(async () => { await db.close(); });

  it('creates a company scoped shipment number, snapshot and all pallet links atomically', async () => {
    const result = await createShipment('request-1', 'hash-1', [palletA, palletB]);
    const value = result.rows[0].result;
    expect(value.duplicate).toBe(false);
    expect(value.shipment.shipment_number).toBe('RX-20270118-000008');
    expect(value.shipment.content_snapshot.shipment.id).toBe(value.shipment.id);
    expect(value.shipment.content_snapshot.shipment.number).toBe(value.shipment.shipment_number);
    const links = await db.query('SELECT pallet_id FROM public.shipment_pallets WHERE shipment_id = $1 ORDER BY pallet_id', [value.shipment.id]);
    expect(links.rows.map((row: any) => row.pallet_id)).toEqual([palletA, palletB].sort());
    await expect(db.query('UPDATE public.cartons SET pallet_id = $1 WHERE id = $2', [palletC, cartonA]))
      .rejects.toThrow('SHIPMENT_CONTENT_LOCKED');
    await expect(db.query('UPDATE public.boxes SET carton_id = $1 WHERE id = $2', [cartonA, boxC]))
      .rejects.toThrow('SHIPMENT_CONTENT_LOCKED');
    await expect(db.query('UPDATE public.labels_units SET box_id = $1 WHERE id = $2', [boxC, unitA]))
      .rejects.toThrow('SHIPMENT_CONTENT_LOCKED');
    await db.query("UPDATE public.pallets SET sscc = '123456789012345866' WHERE id = $1", [palletA]);
    await db.query("UPDATE public.labels_units SET batch = 'ACTIVE-EDIT' WHERE id = $1", [unitA]);
    const unchangedSnapshot = await db.query<any>('SELECT content_snapshot FROM public.shipments WHERE id = $1', [value.shipment.id]);
    expect(unchangedSnapshot.rows[0].content_snapshot).toEqual(value.shipment.content_snapshot);
    const counter = await db.query<any>('SELECT next_value FROM public.shipment_number_counters WHERE company_id = $1 AND shipment_day = $2', [company, '2027-01-18']);
    expect(counter.rows[0].next_value).toBe(8);
  });

  it('dispatches and receives, then allows released pallet reuse without changing shipment history', async () => {
    const first = await createShipment('request-lifecycle-first', 'hash-lifecycle-first', [palletG]);
    const firstId = first.rows[0].result.shipment.id;
    const firstSnapshot = first.rows[0].result.shipment.content_snapshot;
    expect(first.rows[0].result.shipment.status).toBe('draft');

    await db.query("UPDATE public.labels_units SET batch = 'ACTIVE-LIFECYCLE-EDIT' WHERE id = $1", [unitG]);
    await expect(db.query('UPDATE public.cartons SET pallet_id = $1 WHERE id = $2', [palletH, cartonG]))
      .rejects.toThrow('SHIPMENT_CONTENT_LOCKED');

    await transitionShipment(firstId, 'dispatch', 'request-lifecycle-dispatch', '2027-01-18T10:00:00Z');
    const dispatched = await db.query<any>('SELECT status FROM public.shipments WHERE id = $1', [firstId]);
    expect(dispatched.rows[0].status).toBe('dispatched');
    await expect(db.query('UPDATE public.cartons SET pallet_id = $1 WHERE id = $2', [palletH, cartonG]))
      .rejects.toThrow('SHIPMENT_CONTENT_LOCKED');

    await transitionShipment(firstId, 'receive', 'request-lifecycle-receive', '2027-01-18T12:00:00Z');
    const received = await db.query<any>(`SELECT s.status, s.content_snapshot, sp.released_at
      FROM public.shipments AS s JOIN public.shipment_pallets AS sp ON sp.shipment_id = s.id WHERE s.id = $1`, [firstId]);
    expect(received.rows[0].status).toBe('received');
    expect(received.rows[0].content_snapshot).toEqual(firstSnapshot);
    expect(received.rows[0].released_at).not.toBeNull();

    const firstEvents = await db.query<any>(`SELECT event_type, request_id, event_time, payload
      FROM public.traceability_events WHERE shipment_id = $1 ORDER BY event_time`, [firstId]);
    expect(firstEvents.rows.map((row: any) => row.event_type)).toEqual(['shipping', 'receiving']);

    const second = await createShipment('request-lifecycle-reuse', 'hash-lifecycle-reuse', [palletG]);
    const secondId = second.rows[0].result.shipment.id;
    expect(second.rows[0].result.duplicate).toBe(false);
    expect(second.rows[0].result.shipment.content_snapshot.pallets[0].id).toBe(palletG);
    const assignments = await db.query<any>(`SELECT shipment_id, released_at FROM public.shipment_pallets
      WHERE company_id = $1 AND pallet_id = $2 ORDER BY added_at`, [company, palletG]);
    expect(assignments.rows.map((row: any) => [row.shipment_id, row.released_at === null])).toEqual([[firstId, false], [secondId, true]]);

    const firstSnapshotAfterReuse = await db.query<any>('SELECT content_snapshot FROM public.shipments WHERE id = $1', [firstId]);
    const firstEventsAfterReuse = await db.query<any>(`SELECT event_type, request_id, event_time, payload
      FROM public.traceability_events WHERE shipment_id = $1 ORDER BY event_time`, [firstId]);
    expect(firstSnapshotAfterReuse.rows[0].content_snapshot).toEqual(firstSnapshot);
    expect(firstEventsAfterReuse.rows).toEqual(firstEvents.rows);

    await transitionShipment(secondId, 'dispatch', 'request-lifecycle-reuse-dispatch', '2027-01-19T10:00:00Z');
    await transitionShipment(secondId, 'receive', 'request-lifecycle-reuse-receive', '2027-01-19T12:00:00Z');
    await db.query('UPDATE public.cartons SET pallet_id = $1 WHERE id = $2', [palletH, cartonG]);
    const allEvents = await db.query<any>('SELECT count(*)::int AS count FROM public.traceability_events WHERE shipment_id IN ($1,$2)', [firstId, secondId]);
    expect(allEvents.rows[0].count).toBe(4);
  });

  it('backfills a read only snapshot for shipment records that existed before the migration', async () => {
    const result = await db.query<any>('SELECT content_snapshot FROM public.shipments WHERE id = $1', [legacyShipment]);
    expect(result.rows[0].content_snapshot.shipment.number).toBe('RX-20270118-000007');
    expect(result.rows[0].content_snapshot.counts).toMatchObject({ pallets: 1, cartons: 1, boxes: 1, units: 1 });
    expect(result.rows[0].content_snapshot.pallets[0].sscc).toBe('123456789012345798');
    expect(result.rows[0].content_snapshot.skuBatches[0].batch).toBe('OLD-LOT');
  });

  it('returns the same shipment for a duplicate request and conflicts when the request hash changes', async () => {
    const first = await createShipment('request-duplicate', 'hash-duplicate', [palletC]);
    const replay = await createShipment('request-duplicate', 'hash-duplicate', [palletC]);
    expect(replay.rows[0].result.duplicate).toBe(true);
    expect(replay.rows[0].result.shipment.id).toBe(first.rows[0].result.shipment.id);
    await expect(createShipment('request-duplicate', 'changed-hash', [palletC])).rejects.toThrow('SHIPMENT_IDEMPOTENCY_CONFLICT');
  });

  it('rejects a stale hierarchy snapshot after reparenting between content read and creation', async () => {
    const staleSnapshot = await buildSnapshot([palletF]);
    await db.query('UPDATE public.cartons SET pallet_id = $1 WHERE id = $2', [palletG, cartonF]);
    await expect(createShipment('request-stale-hierarchy', 'hash-stale-hierarchy', [palletF], 'Warehouse', staleSnapshot))
      .rejects.toThrow('SHIPMENT_HIERARCHY_CHANGED');
    const shipment = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments WHERE request_id = $1', ['request-stale-hierarchy']);
    expect(shipment.rows[0].count).toBe(0);
  });

  it('rolls back a shipment and all links if a pallet is already assigned', async () => {
    const before = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    await expect(createShipment('request-collision', 'hash-collision', [palletA, palletD])).rejects.toThrow('SHIPMENT_PALLET_ALREADY_ASSIGNED');
    const after = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });

  it('rejects cross-company pallet assignment and preserves a written snapshot', async () => {
    await expect(createShipment('request-foreign', 'hash-foreign', [foreignPallet])).rejects.toThrow('SHIPMENT_PALLET_UNAVAILABLE');

    await db.exec(`
      CREATE FUNCTION public.test_reject_shipment_pallet_link() RETURNS trigger LANGUAGE plpgsql AS $test$
      BEGIN
        IF NEW.pallet_id = '${palletE}'::uuid THEN RAISE EXCEPTION 'TEST_LINK_INSERT_FAILURE'; END IF;
        RETURN NEW;
      END
      $test$;
      CREATE TRIGGER test_reject_shipment_pallet_link BEFORE INSERT ON public.shipment_pallets
      FOR EACH ROW EXECUTE FUNCTION public.test_reject_shipment_pallet_link();
    `);
    const beforeFailedInsert = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    const beforeFailedCounter = await db.query<any>('SELECT next_value FROM public.shipment_number_counters WHERE company_id = $1 AND shipment_day = $2', [company, '2027-01-18']);
    await expect(createShipment('request-link-failure', 'hash-link-failure', [palletE])).rejects.toThrow('TEST_LINK_INSERT_FAILURE');
    const afterFailedInsert = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    const afterFailedCounter = await db.query<any>('SELECT next_value FROM public.shipment_number_counters WHERE company_id = $1 AND shipment_day = $2', [company, '2027-01-18']);
    expect(afterFailedInsert.rows[0].count).toBe(beforeFailedInsert.rows[0].count);
    expect(afterFailedCounter.rows[0].next_value).toBe(beforeFailedCounter.rows[0].next_value);
    await db.exec('DROP TRIGGER test_reject_shipment_pallet_link ON public.shipment_pallets; DROP FUNCTION public.test_reject_shipment_pallet_link();');

    const created = await createShipment('request-immutable', 'hash-immutable', [palletE]);
    const id = created.rows[0].result.shipment.id;
    await expect(db.query(`UPDATE public.shipments SET content_snapshot = '{"changed":true}'::jsonb WHERE id = $1`, [id])).rejects.toThrow('SHIPMENT_CONTENT_SNAPSHOT_IMMUTABLE');
    await expect(db.query(`INSERT INTO public.print_manifests(company_id,shipment_id,status,format,item_count) VALUES ($1,$2,'reprinted','pdf',1)`, [company, id])).rejects.toThrow();
    await db.query(`INSERT INTO public.print_manifests(company_id,shipment_id,status,format,item_count,reprint_reason) VALUES ($1,$2,'reprinted','pdf',1,'Damaged in transit')`, [company, id]);
  });

  it('extends shipment number padding without truncation after six digits', async () => {
    await db.query('UPDATE public.shipment_number_counters SET next_value = 999999 WHERE company_id = $1 AND shipment_day = $2', [company, '2027-01-18']);
    const created = await createShipment('request-overflow', 'hash-overflow', [palletH]);
    expect(created.rows[0].result.shipment.shipment_number).toBe('RX-20270118-1000000');
  });
});
