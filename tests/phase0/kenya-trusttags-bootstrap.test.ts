import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Kenya / TrustTags company bootstrap', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000801';
  const configuredCompany = '00000000-0000-4000-8000-000000000802';
  const actor = '00000000-0000-4000-8000-000000000803';

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies (id uuid PRIMARY KEY);
      INSERT INTO companies VALUES ('${company}'), ('${configuredCompany}');
      CREATE TABLE regulatory_integrations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        provider_key text NOT NULL,
        country_code text NOT NULL,
        mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox','production')),
        enabled boolean NOT NULL DEFAULT false,
        endpoint_url text,
        credential_ciphertext text,
        protocol_confirmed boolean NOT NULL DEFAULT false,
        connection_status text NOT NULL DEFAULT 'not_connected' CHECK (connection_status IN ('not_connected','configured','verified','error')),
        created_by uuid,
        updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id, provider_key)
      );
      CREATE TABLE regulatory_adapter_profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        country_code text NOT NULL,
        profile_key text NOT NULL,
        adapter_version text NOT NULL,
        enabled boolean NOT NULL DEFAULT true,
        configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_by uuid,
        updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id,country_code,profile_key,adapter_version)
      );
      CREATE TABLE regulatory_file_profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        country_code text NOT NULL,
        provider_key text NOT NULL,
        profile_version text NOT NULL,
        column_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
        response_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_by uuid,
        updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id,country_code,provider_key,profile_version)
      );
      INSERT INTO regulatory_integrations (company_id,provider_key,country_code,mode,enabled,endpoint_url,credential_ciphertext,protocol_confirmed,connection_status,created_by,updated_by)
      VALUES ('${configuredCompany}','trusttags','KE','production',false,'https://configured.example.test','ciphertext-kept',true,'verified','${actor}','${actor}');
      INSERT INTO regulatory_adapter_profiles (company_id,country_code,profile_key,adapter_version,enabled,configuration,created_by,updated_by)
      VALUES ('${configuredCompany}','KE','kenya-configurable-v1','ke-custom-v1',false,'{"custom":true}'::jsonb,'${actor}','${actor}');
      INSERT INTO regulatory_file_profiles (company_id,country_code,provider_key,profile_version,column_mapping,response_mapping,created_by,updated_by)
      VALUES ('${configuredCompany}','KE','trusttags-file','trusttags-custom-v1','{"serial":"serial_number"}'::jsonb,'{"statusHeader":"result"}'::jsonb,'${actor}','${actor}');
    `);
    await db.exec(readFileSync('supabase/migrations/20270114010000_kenya_trusttags_bootstrap.sql', 'utf8'));
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('creates tenant-scoped Kenya PPB file-exchange defaults once', async () => {
    const first = await db.query<any>('SELECT public.bootstrap_kenya_trusttags_company($1,$2) result', [company, actor]);
    const replay = await db.query<any>('SELECT public.bootstrap_kenya_trusttags_company($1,$2) result', [company, actor]);
    expect(first.rows[0].result).toMatchObject({
      status: 'file_exchange_ready',
      message: 'TrustTags file exchange ready; live API not configured',
      country_code: 'KE',
      provider_key: 'trusttags',
      mode: 'file_exchange',
      enabled: true,
      protocol_confirmed: false,
      connection_status: 'not_configured',
      live_api_configured: false,
    });
    expect(replay.rows[0].result).toMatchObject(first.rows[0].result);

    const counts = await db.query<any>(`SELECT
      (SELECT count(*)::int FROM regulatory_integrations WHERE company_id=$1 AND provider_key='trusttags') integrations,
      (SELECT count(*)::int FROM regulatory_adapter_profiles WHERE company_id=$1 AND country_code='KE') adapters,
      (SELECT count(*)::int FROM regulatory_file_profiles WHERE company_id=$1 AND country_code='KE' AND provider_key='trusttags-file') files`, [company]);
    expect(counts.rows[0]).toEqual({ integrations: 1, adapters: 1, files: 1 });
    const integration = await db.query<any>('SELECT mode,enabled,endpoint_url,credential_ciphertext,protocol_confirmed,connection_status FROM regulatory_integrations WHERE company_id=$1', [company]);
    expect(integration.rows[0]).toEqual({ mode: 'file_exchange', enabled: true, endpoint_url: null, credential_ciphertext: null, protocol_confirmed: false, connection_status: 'not_configured' });

    const adapter = await db.query<any>('SELECT profile_key,adapter_version,enabled,configuration FROM regulatory_adapter_profiles WHERE company_id=$1', [company]);
    expect(adapter.rows[0]).toMatchObject({ profile_key: 'kenya-configurable-v1', adapter_version: 'ke-1.0.0', enabled: true });
    expect(adapter.rows[0].configuration.profile_name).toBe('Kenya PPB');
    const file = await db.query<any>('SELECT profile_version,column_mapping FROM regulatory_file_profiles WHERE company_id=$1', [company]);
    expect(file.rows[0]).toMatchObject({ profile_version: 'trusttags-csv-v1' });
    expect(file.rows[0].column_mapping.serial).toBe('serial');
  });

  it('preserves another company’s existing API and file configuration', async () => {
    const result = await db.query<any>('SELECT public.bootstrap_kenya_trusttags_company($1,$2) result', [configuredCompany, actor]);
    expect(result.rows[0].result.mode).toBe('production');
    expect(result.rows[0].result.enabled).toBe(false);
    expect(result.rows[0].result.live_api_configured).toBe(true);

    const integration = await db.query<any>('SELECT mode,enabled,endpoint_url,credential_ciphertext,protocol_confirmed,connection_status FROM regulatory_integrations WHERE company_id=$1', [configuredCompany]);
    expect(integration.rows[0]).toEqual({ mode: 'production', enabled: false, endpoint_url: 'https://configured.example.test', credential_ciphertext: 'ciphertext-kept', protocol_confirmed: true, connection_status: 'verified' });
    const adapterCount = await db.query<any>('SELECT count(*)::int count FROM regulatory_adapter_profiles WHERE company_id=$1', [configuredCompany]);
    const file = await db.query<any>('SELECT count(*)::int count, max(profile_version) version FROM regulatory_file_profiles WHERE company_id=$1', [configuredCompany]);
    expect(adapterCount.rows[0].count).toBe(1);
    expect(file.rows[0]).toEqual({ count: 1, version: 'trusttags-custom-v1' });

    const otherTenant = await db.query<any>('SELECT count(*)::int count FROM regulatory_integrations WHERE company_id=$1', [company]);
    expect(otherTenant.rows[0].count).toBe(1);
  });
});
