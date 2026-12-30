import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 5.1 Integration Hub migration compatibility', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000951';
  const owner = '00000000-0000-4000-8000-000000000952';
  const integration = '00000000-0000-4000-8000-000000000953';
  const otherCompany = '00000000-0000-4000-8000-000000000955';
  const otherOwner = '00000000-0000-4000-8000-000000000956';
  const otherIntegration = '00000000-0000-4000-8000-000000000957';
  const manager = '00000000-0000-4000-8000-000000000958';
  const managerUser = '00000000-0000-4000-8000-000000000959';
  const scopedIntegration = '00000000-0000-4000-8000-000000000960';
  const outOfScopeIntegration = '00000000-0000-4000-8000-000000000961';

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TABLE companies (id uuid PRIMARY KEY, user_id uuid NOT NULL);
      CREATE TABLE plants (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), UNIQUE(company_id,id));
      CREATE TABLE seats (id uuid PRIMARY KEY, company_id uuid NOT NULL, user_id uuid NOT NULL, status text NOT NULL, active boolean NOT NULL, role text NOT NULL);
      CREATE TABLE seat_plant_assignments (company_id uuid NOT NULL, seat_id uuid NOT NULL, plant_id uuid NOT NULL, status text NOT NULL);
      CREATE TABLE seat_line_assignments (company_id uuid NOT NULL, seat_id uuid NOT NULL, plant_id uuid NOT NULL, production_line_id uuid NOT NULL, status text NOT NULL);
      CREATE TABLE plant_production_lines (id uuid PRIMARY KEY, company_id uuid NOT NULL, plant_id uuid NOT NULL, is_active boolean NOT NULL, UNIQUE(company_id,plant_id,id));
      INSERT INTO companies VALUES ('${company}','${owner}'),('${otherCompany}','${otherOwner}');
      INSERT INTO plants VALUES ('00000000-0000-4000-8000-000000000954','${company}');
      INSERT INTO plants VALUES ('00000000-0000-4000-8000-000000000962','${company}');
      INSERT INTO seats VALUES ('${manager}','${company}','${managerUser}','active',true,'plant_manager');
      INSERT INTO seat_plant_assignments VALUES ('${company}','${manager}','00000000-0000-4000-8000-000000000954','active');
    `);
    await db.exec(readFileSync('supabase/migrations/20270116010000_phase51_integration_hub.sql','utf8'));
    await db.query(`INSERT INTO public.company_integrations
      (id,company_id,provider_key,category,display_name,auth_strategy,adapter_version,idempotency_key,created_by,updated_by)
      VALUES ($1,$2,'csv_file_exchange','erp','CSV Import','file_exchange','phase51-1.0.0','create-1',$3,$3)`, [integration,company,owner]);
    await db.query(`INSERT INTO public.company_integrations
      (id,company_id,provider_key,category,display_name,auth_strategy,adapter_version,idempotency_key,created_by,updated_by)
      VALUES ($1,$2,'csv_file_exchange','erp','Other CSV Import','file_exchange','phase51-1.0.0','create-2',$3,$3)`, [otherIntegration,otherCompany,otherOwner]);
    await db.query(`INSERT INTO public.company_integrations
      (id,company_id,provider_key,category,display_name,auth_strategy,adapter_version,idempotency_key,plant_id,created_by,updated_by)
      VALUES ($1,$2,'csv_file_exchange','erp','Assigned Plant Import','file_exchange','phase51-1.0.0','create-3','00000000-0000-4000-8000-000000000954',$3,$3),
             ($4,$2,'csv_file_exchange','erp','Other Plant Import','file_exchange','phase51-1.0.0','create-4','00000000-0000-4000-8000-000000000962',$3,$3)`, [scopedIntegration,company,owner,outOfScopeIntegration]);
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('creates the provider registry and tenant-scoped append-only hub tables', async () => {
    const providers = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM public.integration_providers');
    const rls = await db.query<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE relname='company_integrations'`);
    expect(Number(providers.rows[0].count)).toBeGreaterThanOrEqual(12);
    expect(rls.rows[0].relrowsecurity).toBe(true);
  });

  it('stores credentials separately and never grants authenticated reads of ciphertext', async () => {
    const privileges = await db.query<{ allowed: boolean }>(`SELECT has_table_privilege('authenticated','public.integration_credentials','SELECT') AS allowed`);
    expect(privileges.rows[0].allowed).toBe(false);
    await expect(db.query(`INSERT INTO public.integration_credentials (company_id,integration_id,auth_strategy,encrypted_payload,created_by,updated_by) VALUES ($1,$2,'api_key','ciphertext',$3,$3)`, [company,integration,owner])).resolves.toBeDefined();
  });

  it('enforces an atomic per-integration webhook rate limit', async () => {
    const args=[company,integration,'2027-01-01T12:10:05.000Z',2];
    const first=await db.query<{allowed:boolean}>('SELECT public.phase51_consume_webhook_rate_limit($1,$2,$3,$4) AS allowed',args);
    const second=await db.query<{allowed:boolean}>('SELECT public.phase51_consume_webhook_rate_limit($1,$2,$3,$4) AS allowed',args);
    const third=await db.query<{allowed:boolean}>('SELECT public.phase51_consume_webhook_rate_limit($1,$2,$3,$4) AS allowed',args);
    expect(first.rows[0].allowed).toBe(true);
    expect(second.rows[0].allowed).toBe(true);
    expect(third.rows[0].allowed).toBe(false);
  });

  it('allows tenant members to read permitted integrations while keeping audit rows append-only', async () => {
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [owner]);
    await db.exec('SET ROLE authenticated');
    const visible = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM public.company_integrations');
    expect(Number(visible.rows[0].count)).toBe(3);
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [otherOwner]);
    await db.exec('SET ROLE authenticated');
    const otherVisible = await db.query<{ id:string }>('SELECT id::text FROM public.company_integrations');
    expect(otherVisible.rows.map((row)=>row.id)).toEqual([otherIntegration]);
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [managerUser]);
    await db.exec('SET ROLE authenticated');
    const managerVisible = await db.query<{ id:string }>('SELECT id::text FROM public.company_integrations');
    expect(managerVisible.rows.map((row)=>row.id)).toEqual([scopedIntegration]);
    await db.exec('RESET ROLE');
    const audit = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM public.integration_audit_events WHERE integration_id=$1', [integration]);
    expect(Number(audit.rows[0].count)).toBe(2);
    await expect(db.query('UPDATE public.integration_audit_events SET action=\'tampered\' WHERE integration_id=$1',[integration])).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM public.integration_audit_events WHERE integration_id=$1',[integration])).rejects.toThrow(/append-only/);
  });
});
