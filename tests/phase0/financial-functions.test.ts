import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';

const security = readFileSync('supabase/migrations/20261226010000_phase0_verified_function_security.sql','utf8');
const refunds = readFileSync('supabase/migrations/20261226020000_phase0_operation_linked_refunds.sql','utf8');
const live = readFileSync('tests/phase0/fixtures/live-quota-payment-functions.sql','utf8');
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002';
let db: PGlite;
async function role<T>(name: string, fn:()=>Promise<T>) {
  await db.exec(`SET ROLE ${name}`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}
const consume=(id='debit',qty=8,company=A,metric='unit')=>role('service_role',()=>db.query<any>('SELECT consume_entitlement($1,$2,$3,$4) AS result',[company,metric,qty,id]));
const refund=(qty=8,id='refund',debit='debit',company=A,metric='unit')=>role('service_role',()=>db.query<any>('SELECT refund_entitlement($1,$2,$3,$4,$5) AS result',[company,metric,qty,id,debit]));
const capture=(payment='pay',amount=100)=>role('service_role',()=>db.query<any>("SELECT process_payment_intent_capture('order',$1,$2,'correlation') AS result",[payment,amount]));

beforeAll(async()=>{
  db=new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA extensions;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    CREATE TYPE entitlement_key_enum AS ENUM ('unit','box','carton','pallet','seat','plant','handset');
    CREATE TABLE companies(id uuid PRIMARY KEY);
    CREATE TABLE usage_counters(company_id uuid,metric_type text,period_start date,period_end date,
      used_quantity integer CHECK(used_quantity>=0),updated_at timestamptz,UNIQUE(company_id,metric_type,period_start));
    CREATE TABLE usage_events(company_id uuid,metric_type text,quantity integer CHECK(quantity>0),source text,reference_id text,created_at timestamptz);
    CREATE TABLE company_addon_topups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,
      entitlement_key entitlement_key_enum,purchased_quantity bigint,consumed_quantity bigint DEFAULT 0,
      status text DEFAULT 'paid',expires_at timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz);
    CREATE TABLE entitlement_operation_log(company_id uuid,operation text,request_id text,metric text,quantity integer,response_json jsonb,
      UNIQUE(company_id,operation,request_id));
    CREATE TABLE quotes(id uuid PRIMARY KEY,company_id uuid,final_total_paise integer,totals_snapshot_json jsonb,status text);
    CREATE TABLE payment_intents(id uuid PRIMARY KEY,quote_id uuid,razorpay_order_id text,razorpay_payment_id text,status text,
      processed_at timestamptz,processed_correlation_id text,updated_at timestamptz);
    -- Test-only snapshot. The real snapshot body was not supplied; its behavior is not certified here.
    CREATE FUNCTION get_company_entitlement_snapshot(p_company_id uuid,p_at timestamptz) RETURNS jsonb LANGUAGE sql AS $$
      SELECT jsonb_build_object('state','ACTIVE','period_start',current_date,'period_end',current_date+30,
        'limits',jsonb_build_object('unit',5),'usage',jsonb_build_object('unit',u),
        'remaining',jsonb_build_object('unit',5-u+t))
      FROM (SELECT coalesce((SELECT used_quantity FROM usage_counters WHERE company_id=p_company_id AND metric_type='UNIT' AND period_start=current_date),0) AS u,
        coalesce((SELECT sum(purchased_quantity-consumed_quantity) FROM company_addon_topups WHERE company_id=p_company_id AND status IN ('paid','consumed')),0) AS t) q
    $$;
  `);
  await db.exec(live);
  // Other exact signatures are ACL placeholders only; never claimed as behavioral tests.
  for(const match of security.matchAll(/ALTER FUNCTION (public\.[^\n]+?) SET search_path/g)) {
    if(/public\.(consume_entitlement|process_payment_intent_capture)\(/.test(match[1])) continue;
    await db.exec(`CREATE FUNCTION ${match[1]} RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;`);
  }
  await db.exec('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon,authenticated,service_role');
  await db.exec(security);
  await db.exec(refunds);
},30000);
afterAll(async()=>{await db?.close()});
beforeEach(async()=>{
  await db.exec(`TRUNCATE entitlement_refunds,entitlement_consumption_sources,entitlement_operation_log,usage_counters,usage_events,company_addon_topups,companies,quotes,payment_intents CASCADE;
    INSERT INTO companies VALUES ('${A}'),('${B}');
    INSERT INTO company_addon_topups(company_id,entitlement_key,purchased_quantity) VALUES ('${A}','unit',4),('${B}','unit',20);
    INSERT INTO quotes VALUES ('${A}','${A}',100,'{"final_total_paise":100}','active');
    INSERT INTO payment_intents(id,quote_id,razorpay_order_id,status) VALUES ('${A}','${A}','order','created');`);
});

describe('verified function security',()=>{
  it('revokes all reviewed overloads from clients and fixes their search paths',async()=>{
    const rows=await db.query<any>(`SELECT proname,proconfig,
      has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
      has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated,
      has_function_privilege('service_role',p.oid,'EXECUTE') AS server
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND proname <> 'get_company_entitlement_snapshot'`);
    expect(rows.rows.length).toBe(24);
    for(const r of rows.rows){expect(r.anon).toBe(false);expect(r.authenticated).toBe(false);expect(r.server).toBe(true);expect(r.proconfig.join()).toContain('pg_catalog, public');expect(r.proconfig.join()).toContain('pg_temp')}
  });
  it('denies direct cross-company quota, payment and other sensitive RPC calls',async()=>{
    for(const client of ['anon','authenticated']) await role(client,async()=>{
      await expect(db.query('SELECT consume_entitlement($1,\'unit\',1,\'evil\')',[B])).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT refund_entitlement($1,\'unit\',1,\'evil\',\'debit\')',[B])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT process_payment_intent_capture('order','evil',100,'x')")).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT next_sscc_serial_refs(1)")).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT full_trace_hierarchy($1,'foreign')",[B])).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT * FROM entitlement_consumption_sources')).rejects.toThrow(/permission denied/);
      await expect(db.exec('CREATE TABLE public.shadow(id int)')).rejects.toThrow(/permission denied/);
    });
  });
});

describe('operation-linked quota compensation',()=>{
  it('preserves base-first consumption and reverses exact sources with replay protection',async()=>{
    const debit=await consume(); expect(debit.rows[0].result).toMatchObject({base_consumed:5,topup_consumed:3});
    expect((await consume()).rows).toEqual(debit.rows);
    await expect(consume('debit',7)).rejects.toThrow(/REQUEST_PAYLOAD_MISMATCH/);
    expect((await refund(2)).rows[0].result).toMatchObject({base_refunded:0,topup_refunded:2});
    await refund(2);
    await expect(refund(1)).rejects.toThrow(/REQUEST_PAYLOAD_MISMATCH/);
    expect((await refund(6,'rest')).rows[0].result).toMatchObject({base_refunded:5,topup_refunded:1});
    await expect(refund(1,'extra')).rejects.toThrow(/REFUND_EXCEEDS_CONSUMPTION/);
    expect((await db.query<any>('SELECT used_quantity FROM usage_counters')).rows[0].used_quantity).toBe(0);
    expect((await db.query<any>('SELECT consumed_quantity FROM company_addon_topups WHERE company_id=$1',[A])).rows[0].consumed_quantity).toBe(0);
  });
  it('rejects missing, foreign, mismatched and historical debit sources',async()=>{
    await consume();
    await expect(refund(1,'r','debit',B)).rejects.toThrow(/REFUND_SOURCE_UNAVAILABLE/);
    await expect(refund(1,'r','missing')).rejects.toThrow(/REFUND_SOURCE_UNAVAILABLE/);
    await expect(refund(1,'r','debit',A,'box')).rejects.toThrow(/REFUND_METRIC_MISMATCH/);
    await db.query("INSERT INTO entitlement_operation_log VALUES ($1,'consume','old','unit',2,'{}')",[A]);
    await expect(refund(1,'r','old')).rejects.toThrow(/REFUND_SOURCE_UNAVAILABLE/);
    await expect(refund(0)).rejects.toThrow(/INVALID_REFUND_INPUT/);
    await expect(consume('negative',-1)).rejects.toThrow(/INVALID_QUANTITY/);
  });
  it('rolls back all source reversals if a later counter cannot be reconciled',async()=>{
    await consume();
    await db.exec('UPDATE usage_counters SET used_quantity=0');
    await expect(refund()).rejects.toThrow(/REFUND_COUNTER_RECONCILIATION_REQUIRED/);
    expect((await db.query<any>('SELECT consumed_quantity FROM company_addon_topups WHERE company_id=$1',[A])).rows[0].consumed_quantity).toBe(3);
    expect((await db.query('SELECT * FROM entitlement_refunds')).rows).toHaveLength(0);
  });
  it('does not refund expired top-ups or closed base periods',async()=>{
    await consume();
    await db.query('UPDATE company_addon_topups SET expires_at=now()-interval \'1 day\' WHERE company_id=$1',[A]);
    await expect(refund(1)).rejects.toThrow(/REFUND_TOPUP_RECONCILIATION_REQUIRED/);
    await db.query('UPDATE company_addon_topups SET expires_at=NULL WHERE company_id=$1',[A]);
    await db.exec("UPDATE entitlement_consumption_sources SET period_start=current_date-31,period_end=current_date-1");
    await expect(refund()).rejects.toThrow(/REFUND_PERIOD_CLOSED/);
  });
  it('reverses multiple FIFO top-ups and keeps other companies unchanged',async()=>{
    await db.query("INSERT INTO company_addon_topups(company_id,entitlement_key,purchased_quantity,created_at) VALUES ($1,'unit',4,now()+interval '1 second')",[A]);
    await consume('multi',12);
    await refund(6,'r','multi');
    const sums=await db.query<any>('SELECT company_id,sum(consumed_quantity)::int AS used FROM company_addon_topups GROUP BY company_id');
    expect(sums.rows.find(r=>r.company_id===A).used).toBe(1);expect(sums.rows.find(r=>r.company_id===B).used).toBe(0);
    await refund(6,'r2','multi');
    await expect(refund(1,'r3','multi')).rejects.toThrow(/REFUND_EXCEEDS_CONSUMPTION/);
  });
  it('rejects a different active period even when the original date range still includes today',async()=>{
    await consume('base',5);
    await db.exec('UPDATE entitlement_consumption_sources SET period_start=current_date-1; UPDATE usage_counters SET period_start=current_date-1');
    await expect(refund(5,'r','base')).rejects.toThrow(/REFUND_PERIOD_CLOSED/);
    expect((await db.query<any>('SELECT used_quantity FROM usage_counters')).rows[0].used_quantity).toBe(5);
  });
});

describe('actual live payment capture body',()=>{
  it('captures once, replays the same payment and rejects conflicting captures',async()=>{
    expect((await capture()).rows[0].result).toMatchObject({success:true,duplicate:false});
    expect((await capture()).rows[0].result).toMatchObject({success:true,duplicate:true});
    await expect(capture('different')).rejects.toThrow(/PAYMENT_INTENT_ALREADY_CAPTURED/);
  });
  it('rejects invalid or mismatched amounts without marking payment paid',async()=>{
    await expect(capture('pay',99)).rejects.toThrow(/PAYMENT_AMOUNT_MISMATCH/);
    await expect(capture('pay',0)).rejects.toThrow(/INVALID_PAYMENT_AMOUNT/);
    await expect(capture('')).rejects.toThrow(/PAYMENT_ID_REQUIRED/);
    expect((await db.query<any>('SELECT status,razorpay_payment_id FROM payment_intents')).rows[0]).toEqual({status:'created',razorpay_payment_id:null});
  });
});
