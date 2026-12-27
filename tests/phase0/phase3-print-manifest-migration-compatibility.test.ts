import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Phase 3 print manifest lifecycle migration', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE print_manifests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid NOT NULL REFERENCES companies(id),format text NOT NULL CHECK(format IN ('pdf','png','zpl','epl','csv')),item_count integer NOT NULL,checksum_sha256 text,status text NOT NULL DEFAULT 'prepared' CHECK(status IN ('prepared','downloaded','sent_to_printer','completed','failed')),generation_batch_id uuid,plant_id uuid,printer_name text,requested_by uuid,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO companies VALUES ('00000000-0000-4000-8000-000000000501');
      INSERT INTO print_manifests(company_id,format,item_count) VALUES ('00000000-0000-4000-8000-000000000501','pdf',3);`);
    await db.exec(readFileSync('supabase/migrations/20270101010000_phase3_print_manifest_lifecycle.sql', 'utf8'));
  }, 30000);
  afterAll(async () => { await db?.close(); });
  it('adds forward-compatible statuses and supports audited idempotent print confirmation', async () => {
    const manifest = await db.query<any>(`SELECT id FROM print_manifests LIMIT 1`);
    const company = '00000000-0000-4000-8000-000000000501';
    const actor = '00000000-0000-4000-8000-000000000502';
    const id = manifest.rows[0].id;
    const first = await db.query<any>(`SELECT phase3_transition_print_manifest($1,$2,'printed','print-req-1',$3,NULL,'2026-12-27T00:00:00Z') AS result`, [company, id, actor]);
    const replay = await db.query<any>(`SELECT phase3_transition_print_manifest($1,$2,'printed','print-req-1',$3,NULL,'2026-12-27T00:00:01Z') AS result`, [company, id, actor]);
    expect(first.rows[0].result.duplicate).toBe(false);
    expect(replay.rows[0].result.duplicate).toBe(true);
    const count = await db.query<any>(`SELECT count(*)::int AS count FROM print_manifest_events`);
    expect(count.rows[0].count).toBe(1);
    await expect(db.query(`SELECT phase3_transition_print_manifest($1,$2,'damaged','print-req-2',$3,NULL,'2026-12-27T00:00:02Z')`, [company, id, actor])).rejects.toThrow(/INVALID_PRINT_TRANSITION/);
  });
});
