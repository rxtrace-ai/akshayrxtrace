import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 2 migration against the deployed-style pallets key', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      CREATE TABLE public.plants (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES public.companies(id),
        UNIQUE (company_id, id)
      );
      -- Mirrors the current pallet identity: id is the primary key. There is
      -- deliberately no UNIQUE(company_id,id) composite key in this fixture.
      CREATE TABLE public.pallets (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES public.companies(id),
        sscc text NOT NULL
      );
    `);
    await db.exec(readFileSync('supabase/migrations/20261229010000_phase2_shipments_trace_events.sql', 'utf8'));
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('references the pallets primary key and retains active-pallet uniqueness', async () => {
    const fk = await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint WHERE conrelid='public.shipment_pallets'::regclass
        AND contype='f' AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (pallet_id)%'`);
    expect(fk.rows).toEqual([{ def: 'FOREIGN KEY (pallet_id) REFERENCES pallets(id) ON DELETE RESTRICT' }]);

    const index = await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes
      WHERE schemaname='public' AND tablename='shipment_pallets'
        AND indexname='shipment_pallets_company_active_pallet_key'`);
    expect(index.rows).toHaveLength(1);
    expect(index.rows[0].indexdef).toContain('UNIQUE INDEX');
    expect(index.rows[0].indexdef).toContain('WHERE (released_at IS NULL)');
  });

  it('does not allow clients direct access to shipment tables or transition RPC', async () => {
    const grants = await db.query<{ shipments: boolean; rpc: boolean }>(`SELECT
      has_table_privilege('authenticated','public.shipment_pallets','INSERT') AS shipments,
      has_function_privilege('authenticated','public.transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamptz)','EXECUTE') AS rpc`);
    expect(grants.rows[0]).toEqual({ shipments: false, rpc: false });
  });

  it('records dispatch and receipt in traceability_events and exposes that history to shipment and EPCIS queries', async () => {
    const companyId = '00000000-0000-4000-8000-000000000101';
    const actorId = '00000000-0000-4000-8000-000000000102';
    const shipmentId = '00000000-0000-4000-8000-000000000103';
    await db.query('INSERT INTO public.companies(id) VALUES ($1)', [companyId]);
    await db.query(`INSERT INTO public.shipments(
      id, company_id, shipment_number, request_id, request_hash, destination_name, created_by
    ) VALUES ($1, $2, 'SHIP-TEST', 'shipment-create-test', 'hash', 'Test destination', $3)`, [shipmentId, companyId, actorId]);

    const dispatch = await db.query<{ result: { status: string; duplicate: boolean } }>(`
      SELECT public.transition_shipment_with_event(
        $1, $2, 'dispatch', 'dispatch-test', '{"type":"ObjectEvent","eventTime":"2026-12-26T00:00:00Z"}'::jsonb, $3, '2026-12-26T00:00:00Z'
      ) AS result`, [companyId, shipmentId, actorId]);
    expect(dispatch.rows[0].result).toMatchObject({ status: 'dispatched', duplicate: false });

    const receive = await db.query<{ result: { status: string; duplicate: boolean } }>(`
      SELECT public.transition_shipment_with_event(
        $1, $2, 'receive', 'receive-test', '{"type":"ObjectEvent","eventTime":"2026-12-26T01:00:00Z"}'::jsonb, $3, '2026-12-26T01:00:00Z'
      ) AS result`, [companyId, shipmentId, actorId]);
    expect(receive.rows[0].result).toMatchObject({ status: 'received', duplicate: false });

    const history = await db.query<{ event_type: string; shipment_id: string }>(`
      SELECT event_type, shipment_id FROM public.traceability_events
      WHERE company_id = $1 AND shipment_id = $2 ORDER BY event_time`, [companyId, shipmentId]);
    expect(history.rows.map((row) => row.event_type)).toEqual(['shipping', 'receiving']);
    expect(history.rows.every((row) => row.shipment_id === shipmentId)).toBe(true);

    const shipmentRoute = readFileSync('app/api/shipments/route.ts', 'utf8');
    const epcisRoute = readFileSync('app/api/epcis/export/route.ts', 'utf8');
    expect(shipmentRoute).toContain('traceability_events(id,event_type,event_time,request_id)');
    expect(epcisRoute).toContain("from('traceability_events').select('payload')");
    expect(epcisRoute).toContain(".eq('company_id', context.companyId).eq('shipment_id', shipmentId)");
  });
});
