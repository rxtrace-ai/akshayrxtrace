import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Isolated PostgreSQL fixtures, not a substitute for the missing live baseline.
// RPC placeholders test ACL preservation only, not production business logic.
const privateTables = [
  'ack_logs','add_ons','admin_idempotency_keys','admin_roles','admin_users',
  'billing_events','coupon_redemptions','coupons','discounts',
  'entitlement_operation_log','erp_import_sessions','handset_tokens',
  'payment_events','payment_intents','plan_items','plant_limit_profiles',
  'printers','quota_allocations','quota_balances','quotes','seat_limit_profiles',
  'sscc_counters','strips_map','subscription_plan_templates','usage_counters',
  'usage_events','user_idempotency_keys','webhook_events','zoho_contact_mapping',
  'zoho_item_mapping','zoho_oauth_tokens','zoho_organization_config',
  'otp_verifications','razorpay_orders','billing_usage',
];
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
let db: PGlite;
const migration = (file: string) => readFileSync(`supabase/migrations/${file}`, 'utf8');
async function asRole<T>(role: string, fn: () => Promise<T>) {
  await db.exec(`SET ROLE ${role}`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE seats(company_id uuid, user_id uuid, status text, role text);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY, user_id uuid, full_name text);
    CREATE TABLE audit_logs(id uuid, company_id uuid);
    CREATE TABLE audit_logs_archive(id uuid, company_id uuid);
    ALTER TABLE audit_logs_archive ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Authenticated users can read audit_logs_archive"
      ON audit_logs_archive FOR SELECT TO authenticated USING (true);
    CREATE VIEW audit_logs_unified AS SELECT * FROM audit_logs;
    CREATE VIEW v_container_hierarchy AS SELECT * FROM companies;
    CREATE VIEW company_quota_snapshot AS SELECT * FROM companies;
    CREATE SEQUENCE sscc_serial_seq;
    CREATE TYPE entitlement_key_enum AS ENUM ('unit','box','carton','pallet');
    CREATE FUNCTION consume_entitlement(uuid,entitlement_key_enum,integer,text)
      RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION process_payment_intent_capture(text,text,integer)
      RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION process_payment_intent_capture(text,text,integer,text)
      RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION next_sscc_serial_refs(integer) RETURNS bigint
      LANGUAGE sql SECURITY DEFINER AS $$ SELECT nextval('sscc_serial_seq') $$;
    ${privateTables.map(t => `CREATE TABLE ${t}(id uuid, company_id uuid);`).join('\n')}
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
    INSERT INTO companies VALUES ('${owner}','${owner}'),('${other}','${other}');
    INSERT INTO user_profiles VALUES ('${owner}','${owner}','Owner'),('${other}','${other}','Other');
    INSERT INTO audit_logs_archive VALUES ('${owner}','${owner}'),('${other}','${other}');
  `);
  await db.exec(migration('20261225010000_phase0_restrict_privileged_access.sql'));
  await db.exec(`
    CREATE TABLE pallets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, sscc text UNIQUE NOT NULL);
    CREATE TABLE cartons(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, sscc text, pallet_id uuid);
    CREATE TABLE boxes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, sscc text, carton_id uuid, pallet_id uuid);
    CREATE TABLE labels_units(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, gtin text, serial text NOT NULL, box_id uuid, code_mode text);
    CREATE UNIQUE INDEX unique_unit_serial_per_company ON labels_units(company_id,serial);
    CREATE UNIQUE INDEX idx_labels_units_company_gtin_unique ON labels_units(company_id,gtin);
    GRANT ALL ON pallets,cartons,boxes,labels_units TO service_role;
    INSERT INTO pallets(id,company_id,sscc) VALUES ('${owner}','${owner}','PA'),('${other}','${other}','PB');
    INSERT INTO cartons(id,company_id,sscc) VALUES ('${owner}','${owner}','CA'),('${other}','${other}','CB');
    INSERT INTO boxes(id,company_id,sscc) VALUES ('${owner}','${owner}','BA'),('${other}','${other}','BB');
  `);
  await db.exec(migration('20261225020000_phase0_serial_and_packaging_integrity.sql'));
  await db.exec(migration('20261225030000_phase0_generation_operations.sql'));
  await db.exec(migration('20261228010000_generation_operation_recovery_lease.sql'));
}, 30000);
afterAll(async () => { await db?.close(); });

describe('generation operation SQL contract', () => {
  it('atomically claims one stale lease and permits a side-effect-free failed retry', async () => {
    await asRole('service_role', async () => {
      await db.query(`INSERT INTO generation_operations(company_id,actor_id,endpoint,request_id,request_hash)
        VALUES ($1,$1,'unit_create','stale-retry','hash')`, [owner]);
      const first = await db.query(`UPDATE generation_operations SET lease_at=now()
        WHERE company_id=$1 AND request_id='stale-retry' AND state='processing' AND lease_at IS NULL RETURNING id`, [owner]);
      const second = await db.query(`UPDATE generation_operations SET lease_at=now()
        WHERE company_id=$1 AND request_id='stale-retry' AND state='processing' AND lease_at IS NULL RETURNING id`, [owner]);
      expect(first.rows).toHaveLength(1);
      expect(second.rows).toHaveLength(0);
      await db.query(`UPDATE generation_operations SET state='failed' WHERE company_id=$1 AND request_id='stale-retry'`, [owner]);
      expect((await db.query(`SELECT state FROM generation_operations WHERE company_id=$1 AND request_id='stale-retry'`, [owner])).rows).toEqual([{ state: 'failed' }]);
    });
  });
  it('denies clients and enforces one company request claim across endpoints', async () => {
    for (const role of ['anon','authenticated']) await asRole(role, async () => {
      await expect(db.query('SELECT * FROM generation_operations')).rejects.toThrow(/permission denied/);
      await expect(db.query(`INSERT INTO generation_operations(company_id,actor_id,endpoint,request_id,request_hash) VALUES ($1,$1,'unit_create','r','hash')`, [owner])).rejects.toThrow(/permission denied/);
    });
    await asRole('service_role', async () => {
      const insert = `INSERT INTO generation_operations(company_id,actor_id,endpoint,request_id,request_hash) VALUES ($1,$1,'unit_create','r','hash')`;
      await db.query(insert, [owner]);
      await expect(db.query(insert, [owner])).rejects.toThrow(/unique constraint/);
      await db.query(insert, [other]);
      await expect(db.query(`UPDATE generation_operations SET state='completed' WHERE company_id=$1`, [owner])).rejects.toThrow(/check constraint/);
    });
  });
});

describe('Phase 0 SQL permissions', () => {
  it('denies private tables to anonymous and authenticated roles', async () => {
    for (const role of ['anon','authenticated']) {
      for (const table of privateTables) {
        await asRole(role, async () => {
          await expect(db.query(`SELECT * FROM ${table}`)).rejects.toThrow(/permission denied/);
          await expect(db.query(`INSERT INTO ${table}(id) VALUES ($1)`, [owner])).rejects.toThrow(/permission denied/);
        });
      }
    }
  });
  it('preserves trusted server access', async () => {
    await asRole('service_role', async () => {
      await db.query('INSERT INTO quotes(id,company_id) VALUES ($1,$1)', [owner]);
      expect((await db.query('SELECT * FROM quotes')).rows).toHaveLength(1);
    });
  });
  it('denies quota, payment overloads and SSCC RPCs to client roles', async () => {
    for (const role of ['anon','authenticated']) await asRole(role, async () => {
      await expect(db.query(`SELECT consume_entitlement($1,'unit',1,'request')`, [owner])).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT process_payment_intent_capture('o','p',1)`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT process_payment_intent_capture('o','p',1,'c')`)).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT next_sscc_serial_refs(1)')).rejects.toThrow(/permission denied/);
    });
  });
  it('preserves server RPC execution and allocation', async () => {
    await asRole('service_role', async () => {
      expect((await db.query('SELECT next_sscc_serial_refs(1) AS value')).rows).toEqual([{ value: 1 }]);
    });
  });
  it('isolates profiles and archive rows and denies identity reassignment', async () => {
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [owner]);
    await asRole('authenticated', async () => {
      expect((await db.query('SELECT id FROM user_profiles')).rows).toEqual([{ id: owner }]);
      expect((await db.query('SELECT id FROM audit_logs_archive')).rows).toEqual([{ id: owner }]);
      await expect(db.query('UPDATE user_profiles SET user_id=$1 WHERE id=$2',[other,owner])).rejects.toThrow(/row-level security/);
      await expect(db.query('SELECT * FROM audit_logs_unified')).rejects.toThrow(/permission denied/);
      await expect(db.query('TRUNCATE audit_logs')).rejects.toThrow(/permission denied/);
    });
  });
  it('does not grant client access to future tables/functions/sequences', async () => {
    await db.exec(`CREATE TABLE future_private(id integer);
      CREATE FUNCTION future_private_fn() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE SEQUENCE future_private_seq;`);
    await asRole('anon', async () => {
      await expect(db.query('SELECT * FROM future_private')).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT future_private_fn()')).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT nextval('future_private_seq')")).rejects.toThrow(/permission denied/);
    });
  });
});

describe('Phase 0 serialization and packaging SQL', () => {
  it('allows multiple units for one GTIN and retains company serial identity', async () => {
    await db.query(`INSERT INTO labels_units(company_id,gtin,serial,code_mode)
      VALUES ($1,'01234567890128','S1','GS1'),($1,'01234567890128','S2','GS1')`,[owner]);
    await expect(db.query(`INSERT INTO labels_units(company_id,gtin,serial) VALUES ($1,'other-gtin','S1')`,[owner])).rejects.toThrow(/unique/);
    await db.query(`INSERT INTO labels_units(company_id,gtin,serial) VALUES ($1,'01234567890128','S1')`,[other]);
  });
  it('rejects duplicate PIC serials with null GTIN', async () => {
    await db.query(`INSERT INTO labels_units(company_id,serial,code_mode) VALUES ($1,'PIC1','PIC')`,[owner]);
    await expect(db.query(`INSERT INTO labels_units(company_id,serial,code_mode) VALUES ($1,'PIC1','PIC')`,[owner])).rejects.toThrow(/unique/);
  });
  it('rejects cross-company parent-child assignments even through direct server writes', async () => {
    await expect(db.query('UPDATE boxes SET carton_id=$1 WHERE id=$2',[other,owner])).rejects.toThrow(/foreign key/);
    await expect(db.query('UPDATE cartons SET pallet_id=$1 WHERE id=$2',[other,owner])).rejects.toThrow(/foreign key/);
    await expect(db.query("UPDATE labels_units SET box_id=$1 WHERE company_id=$2 AND serial='S1'",[other,owner])).rejects.toThrow(/foreign key/);
  });
  it('denies aggregation RPC execution to client roles', async () => {
    await asRole('authenticated', async () => {
      await expect(db.query("SELECT phase0_aggregate($1,'unit','BA',ARRAY['S1'])",[owner])).rejects.toThrow(/permission denied/);
    });
  });
  it('rejects a foreign parent and leaves all children untouched when any code is missing', async () => {
    await asRole('service_role', async () => {
      await expect(db.query("SELECT phase0_aggregate($1,'unit','BB',ARRAY['S1'])",[owner])).rejects.toThrow(/AGGREGATION_NOT_FOUND/);
      await expect(db.query("SELECT phase0_aggregate($1,'unit','BA',ARRAY['S1','missing'])",[owner])).rejects.toThrow(/AGGREGATION_NOT_FOUND/);
      expect((await db.query("SELECT box_id FROM labels_units WHERE company_id=$1 AND serial='S1'",[owner])).rows).toEqual([{box_id:null}]);
    });
  });
  it('aggregates the complete hierarchy, returns actual counts and supports identical retry', async () => {
    await asRole('service_role', async () => {
      for (let repeat=0;repeat<2;repeat++) {
        expect((await db.query("SELECT phase0_aggregate($1,'unit','BA',ARRAY['S1','S2']) AS count",[owner])).rows).toEqual([{count:2}]);
      }
      expect((await db.query("SELECT phase0_aggregate($1,'box','CA',ARRAY['BA']) AS count",[owner])).rows).toEqual([{count:1}]);
      expect((await db.query("SELECT phase0_aggregate($1,'carton','PA',ARRAY['CA']) AS count",[owner])).rows).toEqual([{count:1}]);
    });
  });
  it('rejects reassignment and duplicate submitted child codes', async () => {
    await db.query("INSERT INTO boxes(company_id,sscc) VALUES ($1,'BA2')",[owner]);
    await expect(db.query("SELECT phase0_aggregate($1,'unit','BA2',ARRAY['S1'])",[owner])).rejects.toThrow(/ALREADY_AGGREGATED/);
    await expect(db.query("SELECT phase0_aggregate($1,'unit','BA',ARRAY['S1','S1'])",[owner])).rejects.toThrow(/INVALID_AGGREGATION_INPUT/);
  });
  it('prevents a linked parent from being moved to another company', async () => {
    await expect(db.query('UPDATE boxes SET company_id=$1 WHERE id=$2',[other,owner])).rejects.toThrow(/foreign key/);
  });
});
