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
const legacyShipment = '00000000-0000-4000-8000-000000000701';
const legacyCarton = '00000000-0000-4000-8000-000000000702';
const legacyBox = '00000000-0000-4000-8000-000000000703';
const legacyUnit = '00000000-0000-4000-8000-000000000704';
const sku = '00000000-0000-4000-8000-000000000705';
let db: PGlite;

async function createShipment(requestId: string, hash: string, palletIds: string[], destination = 'Warehouse') {
  const snapshot = { version: 1, shipment: { number: '', date: '2027-01-18' }, pallets: palletIds.map((id, index) => ({ id, sequence: index + 1 })) };
  return db.query<any>(`SELECT public.create_shipment_with_pallets($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result`, [
    company, plant, line, requestId, hash, destination, null, 'Dock Road', 'INV-1', 'PO-1', '2027-01-18', null, null, actor, palletIds, snapshot,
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
      CREATE TABLE public.boxes (id uuid PRIMARY KEY, company_id uuid NOT NULL, carton_id uuid NOT NULL, sscc text NOT NULL);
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
      INSERT INTO public.pallets VALUES ('${palletA}','${company}','123456789012345675','00000000-0000-4000-8000-000000000601'),('${palletB}','${company}','123456789012345705','00000000-0000-4000-8000-000000000602'),('${palletC}','${company}','123456789012345736','00000000-0000-4000-8000-000000000603'),('${foreignPallet}','${otherCompany}','123456789012345767','00000000-0000-4000-8000-000000000604'),('${palletD}','${company}','123456789012345798','00000000-0000-4000-8000-000000000605'),('${palletE}','${company}','123456789012345729','00000000-0000-4000-8000-000000000606');
      INSERT INTO public.skus VALUES ('${sku}','${company}','SKU-LEGACY','Legacy Product');
      INSERT INTO public.shipments(id,company_id,plant_id,production_line_id,shipment_number,request_id,request_hash,destination_name,created_by)
        VALUES ('${legacyShipment}','${company}','${plant}','${line}','OLD-1','old-request','old-hash','Old Warehouse','${actor}');
      INSERT INTO public.shipment_pallets(company_id,shipment_id,pallet_id) VALUES ('${company}','${legacyShipment}','${palletD}');
      INSERT INTO public.cartons VALUES ('${legacyCarton}','${company}','${palletD}','123456789012345682');
      INSERT INTO public.boxes VALUES ('${legacyBox}','${company}','${legacyCarton}','123456789012345699');
      INSERT INTO public.labels_units VALUES ('${legacyUnit}','${company}','${legacyBox}','${sku}','09506000134352','OLD-LOT','2026-01-01','2027-01-01');
    `);
    await db.exec(readFileSync('supabase/migrations/20270119010000_shipment_manifests_and_atomic_content.sql', 'utf8'));
  });
  afterAll(async () => { await db.close(); });

  it('creates a company scoped shipment number, snapshot and all pallet links atomically', async () => {
    const result = await createShipment('request-1', 'hash-1', [palletA, palletB]);
    const value = result.rows[0].result;
    expect(value.duplicate).toBe(false);
    expect(value.shipment.shipment_number).toMatch(/^RX-20270118-\d{6}$/);
    expect(value.shipment.content_snapshot.shipment.id).toBe(value.shipment.id);
    expect(value.shipment.content_snapshot.shipment.number).toBe(value.shipment.shipment_number);
    const links = await db.query('SELECT pallet_id FROM public.shipment_pallets WHERE shipment_id = $1 ORDER BY pallet_id', [value.shipment.id]);
    expect(links.rows.map((row: any) => row.pallet_id)).toEqual([palletA, palletB].sort());
  });

  it('backfills a read only snapshot for shipment records that existed before the migration', async () => {
    const result = await db.query<any>('SELECT content_snapshot FROM public.shipments WHERE id = $1', [legacyShipment]);
    expect(result.rows[0].content_snapshot.shipment.number).toBe('OLD-1');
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

  it('rolls back a shipment and all links if a pallet is already assigned', async () => {
    const before = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    await expect(createShipment('request-collision', 'hash-collision', [palletA, palletD])).rejects.toThrow('SHIPMENT_PALLET_ALREADY_ASSIGNED');
    const after = await db.query<any>('SELECT count(*)::int AS count FROM public.shipments');
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });

  it('rejects cross-company pallet assignment and preserves a written snapshot', async () => {
    await expect(createShipment('request-foreign', 'hash-foreign', [foreignPallet])).rejects.toThrow('SHIPMENT_PALLET_UNAVAILABLE');
    const created = await createShipment('request-immutable', 'hash-immutable', [palletE]);
    const id = created.rows[0].result.shipment.id;
    await expect(db.query(`UPDATE public.shipments SET content_snapshot = '{"changed":true}'::jsonb WHERE id = $1`, [id])).rejects.toThrow('SHIPMENT_CONTENT_SNAPSHOT_IMMUTABLE');
    await expect(db.query(`INSERT INTO public.print_manifests(company_id,shipment_id,status,format,item_count) VALUES ($1,$2,'reprinted','pdf',1)`, [company, id])).rejects.toThrow();
    await db.query(`INSERT INTO public.print_manifests(company_id,shipment_id,status,format,item_count,reprint_reason) VALUES ($1,$2,'reprinted','pdf',1,'Damaged in transit')`, [company, id]);
  });
});
