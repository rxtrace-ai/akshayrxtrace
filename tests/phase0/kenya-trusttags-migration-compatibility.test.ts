import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Kenya / TrustTags file exchange migration compatibility', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000701';
  const otherCompany = '00000000-0000-4000-8000-000000000702';
  const actor = '00000000-0000-4000-8000-000000000703';
  const shipment = '00000000-0000-4000-8000-000000000704';
  const fileContent = 'serial,sscc\r\nS1,P1';
  const checksum = createHash('sha256').update(fileContent).digest('hex');
  const requestHash = 'b'.repeat(64);

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE shipments(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), UNIQUE(company_id,id));
      INSERT INTO companies VALUES ('${company}'),('${otherCompany}');
      INSERT INTO shipments VALUES ('${shipment}','${company}');`);
    await db.exec(readFileSync('supabase/migrations/20270112010000_kenya_trusttags_file_exchange.sql', 'utf8'));
  }, 30000);
  afterAll(async () => { await db?.close(); });

  it('creates tenant-scoped RLS tables and stores an idempotent export with checksum', async () => {
    const first = await db.query<any>(`SELECT public.create_regulatory_export_atomic($1,$2,'KE','trusttags-file','trusttags_csv','ke-1.0.0','rx.csv',$3,2,'request-0001',$4,NULL,'LOT-A',NULL,'{}'::jsonb,'text/csv',$5) result`, [company, actor, checksum, requestHash, fileContent]);
    const replay = await db.query<any>(`SELECT public.create_regulatory_export_atomic($1,$2,'KE','trusttags-file','trusttags_csv','ke-1.0.0','rx.csv',$3,2,'request-0001',$4,NULL,'LOT-A',NULL,'{}'::jsonb,'text/csv',$5) result`, [company, actor, checksum, requestHash, fileContent]);
    expect(first.rows[0].result.duplicate).toBe(false);
    expect(replay.rows[0].result.duplicate).toBe(true);
    const id = first.rows[0].result.manifest.id;
    const file = await db.query<any>('SELECT m.checksum_sha256,m.status,f.file_content FROM regulatory_export_manifests m JOIN regulatory_export_files f ON f.manifest_id=m.id WHERE m.id=$1', [id]);
    expect(file.rows[0]).toMatchObject({ checksum_sha256: checksum, status: 'ready_for_download', file_content: fileContent });
    expect(createHash('sha256').update(file.rows[0].file_content).digest('hex')).toBe(file.rows[0].checksum_sha256);
    const rls = await db.query<any>(`SELECT relrowsecurity FROM pg_class WHERE relname IN ('regulatory_export_manifests','regulatory_export_files','regulatory_import_sessions','regulatory_import_rows')`);
    expect(rls.rows).toHaveLength(4);
    expect(rls.rows.every((row) => row.relrowsecurity)).toBe(true);
    await expect(db.query(`SELECT public.create_regulatory_export_atomic($1,$2,'KE','trusttags-file','trusttags_csv','ke-1.0.0','rx.csv',$3,2,'request-0001',$4,NULL,'LOT-A',NULL,'{}'::jsonb,'text/csv','different')`, [company, actor, checksum, 'c'.repeat(64)])).rejects.toThrow(/REQUEST_ID_REUSED/);
  });

  it('records download history and rejects cross-company access', async () => {
    const created = await db.query<any>(`SELECT id FROM regulatory_export_manifests WHERE company_id=$1`, [company]);
    const id = created.rows[0].id;
    await db.query(`SELECT public.record_regulatory_export_download_atomic($1,$2,$3)`, [company, id, actor]);
    const history = await db.query<any>('SELECT download_count,status FROM regulatory_export_manifests WHERE id=$1', [id]);
    expect(history.rows[0]).toMatchObject({ download_count: 1, status: 'downloaded' });
    expect((await db.query<any>('SELECT count(*)::int count FROM regulatory_export_downloads WHERE manifest_id=$1', [id])).rows[0].count).toBe(1);
    await expect(db.query(`SELECT public.record_regulatory_export_download_atomic($1,$2,$3)`, [otherCompany, id, actor])).rejects.toThrow(/EXPORT_NOT_FOUND/);
  });

  it('previews and commits reconciliation rows atomically, including partial acceptance', async () => {
    const exportRow = await db.query<any>('SELECT id FROM regulatory_export_manifests WHERE company_id=$1 LIMIT 1', [company]);
    const sourceExportId = exportRow.rows[0].id;
    const rows = [
      { row: 2, recordId: 'S1', sku: 'RX-1', batch: 'LOT-A', packagingLevel: 'unit', parentSscc: 'P1', status: 'accepted', source: { status: 'accepted' } },
      { row: 3, recordId: 'S2', sku: 'RX-1', batch: 'LOT-A', packagingLevel: 'unit', parentSscc: 'P1', status: 'rejected', rejectionCode: 'BAD_DATA', rejectionMessage: 'Invalid', source: { status: 'rejected' } },
    ];
    const preview = await db.query<any>(`SELECT public.create_regulatory_import_preview_atomic($1,$2,$3,'KE','trusttags-file','import-0001','response.csv',$4,'ke-1.0.0/trusttags-csv-v1',$5::jsonb,'{}'::jsonb) result`, [company, sourceExportId, actor, checksum, JSON.stringify(rows)]);
    expect(preview.rows[0].result.duplicate).toBe(false);
    const sessionId = preview.rows[0].result.session.id;
    const committed = await db.query<any>('SELECT public.commit_regulatory_import_atomic($1,$2,$3) result', [company, sessionId, actor]);
    expect(committed.rows[0].result.session).toMatchObject({ status: 'partially_accepted', accepted_count: 1, rejected_count: 1 });
    const manifest = await db.query<any>('SELECT status FROM regulatory_export_manifests WHERE id=$1', [sourceExportId]);
    expect(manifest.rows[0].status).toBe('partially_accepted');
    const imported = await db.query<any>('SELECT count(*)::int count FROM regulatory_import_rows WHERE session_id=$1 AND imported_at IS NOT NULL', [sessionId]);
    expect(imported.rows[0].count).toBe(2);
    await expect(db.query(`SELECT public.create_regulatory_import_preview_atomic($1,$2,$3,'KE','trusttags-file','import-0002','response.csv',$4,'ke-1.0.0/trusttags-csv-v1',$5::jsonb,'{}'::jsonb)`, [company, sourceExportId, actor, checksum, JSON.stringify(rows)])).rejects.toThrow(/DUPLICATE_IMPORT/);
    await expect(db.query('SELECT public.commit_regulatory_import_atomic($1,$2,$3)', [otherCompany, sessionId, actor])).rejects.toThrow(/IMPORT_NOT_FOUND/);
  });
});
