import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 3 offline pack-line migration compatibility', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      CREATE TABLE public.aggregation_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES public.companies(id),
        parent_level text NOT NULL,
        parent_code text NOT NULL,
        status text NOT NULL DEFAULT 'open',
        UNIQUE(company_id,id)
      );
    `);
    await db.exec(readFileSync('supabase/migrations/20261230010000_phase3_offline_packline_sync.sql', 'utf8'));
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('adds tenant-scoped event and local-session idempotency without exposing tables to clients', async () => {
    const companyA = '00000000-0000-4000-8000-000000000201';
    const companyB = '00000000-0000-4000-8000-000000000202';
    await db.query('INSERT INTO companies(id) VALUES ($1),($2)', [companyA, companyB]);
    await db.query(`INSERT INTO offline_sync_events(company_id,event_id,event_type,request_hash,request_payload,occurred_at)
      VALUES ($1,'event-1','aggregation_scan','hash','{}','2026-12-26T00:00:00Z')`, [companyA]);
    await expect(db.query(`INSERT INTO offline_sync_events(company_id,event_id,event_type,request_hash,request_payload,occurred_at)
      VALUES ($1,'event-1','aggregation_scan','hash','{}','2026-12-26T00:00:00Z')`, [companyA])).rejects.toThrow(/duplicate key/);
    await expect(db.query(`INSERT INTO offline_sync_events(company_id,event_id,event_type,request_hash,request_payload,occurred_at)
      VALUES ($1,'event-1','aggregation_scan','hash','{}','2026-12-26T00:00:00Z')`, [companyB])).resolves.toBeDefined();
    const foreignSession = await db.query<{ id: string }>(`INSERT INTO aggregation_sessions(company_id,parent_level,parent_code)
      VALUES ($1,'box','foreign-parent') RETURNING id`, [companyB]);
    await expect(db.query(`INSERT INTO offline_sync_events(company_id,event_id,server_session_id,event_type,request_hash,request_payload,occurred_at)
      VALUES ($1,'cross-tenant-event',$2,'aggregation_scan','hash','{}','2026-12-26T00:00:00Z')`, [companyA, foreignSession.rows[0].id])).rejects.toThrow(/foreign key/);

    const access = await db.query<{ rls: boolean; authRead: boolean; authWrite: boolean; serviceWrite: boolean }>(`SELECT
      (SELECT relrowsecurity FROM pg_class WHERE oid='public.offline_sync_events'::regclass) AS rls,
      has_table_privilege('authenticated','public.offline_sync_events','SELECT') AS "authRead",
      has_table_privilege('authenticated','public.offline_sync_events','INSERT') AS "authWrite",
      has_table_privilege('service_role','public.offline_sync_events','INSERT') AS "serviceWrite"`);
    expect(access.rows[0]).toEqual({ rls: true, authRead: false, authWrite: false, serviceWrite: true });

    const indexes = await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='aggregation_sessions' AND indexname='aggregation_sessions_company_offline_session_key'`);
    expect(indexes.rows).toHaveLength(1);
    expect(indexes.rows[0].indexdef).toContain('UNIQUE INDEX');
  });
});
