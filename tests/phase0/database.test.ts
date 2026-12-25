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
}, 30000);
afterAll(async () => { await db?.close(); });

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
