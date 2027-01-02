import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const companyId = 'da88b818-7a18-406f-9f12-65ae1b198010';
const sessionId = '9d05de0e-1f42-4e5d-9eae-190d1f94ba14';
const debitId = `erp:unit_ingest:${sessionId}:batch:0`;
let db: PGlite;
const script = readFileSync('supabase/recovery/20270102_refund_failed_erp_import_da88b818.sql', 'utf8');

async function seed() {
  await db.exec(`TRUNCATE public.entitlement_refunds, public.entitlement_consumption_sources,
      public.entitlement_operation_log, public.erp_import_session_labels, public.labels_units,
      public.erp_import_sessions, public.companies CASCADE;
    INSERT INTO public.companies(id) VALUES ('${companyId}');
    INSERT INTO public.erp_import_sessions(id,company_id,import_type,status,imported_rows)
      VALUES ('${sessionId}','${companyId}','unit','failed',0);
    INSERT INTO public.entitlement_operation_log(company_id,operation,request_id,metric,quantity,response_json)
      VALUES ('${companyId}','consume','${debitId}','unit',2,'{"ok":true}');
    INSERT INTO public.entitlement_consumption_sources(company_id,request_id,metric,quantity,refunded_quantity)
      VALUES ('${companyId}','${debitId}','unit',2,0);`);
}

describe('guarded ERP import quota recovery script', () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TYPE public.entitlement_key_enum AS ENUM ('unit','box','carton','pallet');
      CREATE TABLE public.companies(id uuid PRIMARY KEY);
      CREATE TABLE public.erp_import_sessions(id uuid PRIMARY KEY,company_id uuid NOT NULL,import_type text NOT NULL,status text NOT NULL,imported_rows integer NOT NULL);
      CREATE TABLE public.labels_units(company_id uuid NOT NULL,import_session_id uuid NOT NULL);
      CREATE TABLE public.erp_import_session_labels(company_id uuid NOT NULL,import_session_id uuid NOT NULL);
      CREATE TABLE public.entitlement_operation_log(company_id uuid NOT NULL,operation text NOT NULL,request_id text NOT NULL,metric text,quantity bigint NOT NULL,response_json jsonb NOT NULL);
      CREATE TABLE public.entitlement_consumption_sources(company_id uuid NOT NULL,request_id text NOT NULL,metric text NOT NULL,quantity integer NOT NULL,refunded_quantity integer NOT NULL DEFAULT 0);
      CREATE TABLE public.entitlement_refunds(company_id uuid NOT NULL,request_id text NOT NULL,consumption_request_id text NOT NULL,metric text NOT NULL,quantity integer NOT NULL,response_json jsonb NOT NULL);
      CREATE FUNCTION public.refund_entitlement(p_company_id uuid,p_metric public.entitlement_key_enum,p_qty integer,p_request_id text,p_consumption_request_id text)
      RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE existing jsonb; response jsonb;
      BEGIN
        SELECT response_json INTO existing FROM public.entitlement_refunds
          WHERE company_id=p_company_id AND request_id=p_request_id;
        IF FOUND THEN RETURN existing; END IF;
        UPDATE public.entitlement_consumption_sources SET refunded_quantity=refunded_quantity+p_qty
          WHERE company_id=p_company_id AND request_id=p_consumption_request_id
            AND metric=p_metric::text AND quantity-refunded_quantity>=p_qty;
        IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_SOURCE_UNAVAILABLE'; END IF;
        response := jsonb_build_object('ok',true,'refunded',p_qty,'consumption_request_id',p_consumption_request_id);
        INSERT INTO public.entitlement_refunds VALUES(p_company_id,p_request_id,p_consumption_request_id,p_metric::text,p_qty,response);
        RETURN response;
      END $$;`);
    await seed();
  });
  beforeEach(seed);
  afterAll(async () => { await db?.close(); });

  it('checks production evidence, refunds through the RPC, and safely replays the same refund', async () => {
    await db.exec(script);
    await db.exec(script);
    expect((await db.query('SELECT refunded_quantity FROM public.entitlement_consumption_sources WHERE request_id=$1', [debitId])).rows)
      .toEqual([{ refunded_quantity: 2 }]);
    expect((await db.query('SELECT count(*)::integer AS count FROM public.entitlement_refunds')).rows)
      .toEqual([{ count: 1 }]);
  });

  it('refuses to refund when saved labels contradict the supplied evidence', async () => {
    await db.query('INSERT INTO public.labels_units VALUES ($1,$2)', [companyId, sessionId]);
    await expect(db.exec(script)).rejects.toThrow(/RECOVERY_GUARD_LABELS_EXIST/);
    await db.exec('ROLLBACK');
    expect((await db.query('SELECT refunded_quantity FROM public.entitlement_consumption_sources WHERE request_id=$1', [debitId])).rows)
      .toEqual([{ refunded_quantity: 0 }]);
  });
});
