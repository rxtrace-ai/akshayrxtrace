import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('Print Center production lines and queued manifests', () => {
  let db:PGlite;
  const company='00000000-0000-4000-8000-000000000701';
  const plant='00000000-0000-4000-8000-000000000702';
  const actor='00000000-0000-4000-8000-000000000703';
  beforeAll(async()=>{
    db=new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE plants(id uuid PRIMARY KEY,company_id uuid NOT NULL REFERENCES companies(id),UNIQUE(company_id,id));
      CREATE TABLE print_manifests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid NOT NULL REFERENCES companies(id),format text NOT NULL CHECK(format IN ('pdf','png','zpl','epl','csv')),item_count integer NOT NULL,checksum_sha256 text,status text NOT NULL DEFAULT 'prepared' CHECK(status IN ('prepared','downloaded','sent_to_printer','completed','failed')),generation_batch_id uuid,plant_id uuid,printer_name text,requested_by uuid,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO companies VALUES ('${company}');
      INSERT INTO plants VALUES ('${plant}','${company}');`);
    for(const migration of ['20270101010000_phase3_print_manifest_lifecycle.sql','20270102010000_phase3_print_manifest_selection_metadata.sql','20270103010000_phase3_local_print_agent.sql','20270104010000_print_center_lines_queue.sql'])
      await db.exec(readFileSync(`supabase/migrations/${migration}`,'utf8'));
  },30000);
  afterAll(async()=>await db?.close());

  it('scopes lines to a company and plant and stores a queued print event',async()=>{
    const line=(await db.query<any>(`INSERT INTO plant_production_lines(company_id,plant_id,name) VALUES($1,$2,'Line 1') RETURNING id`,[company,plant])).rows[0].id;
    const inserted=(await db.query<any>(`INSERT INTO print_manifests(company_id,plant_id,production_line_id,sku_name_snapshot,expiry_snapshot,identifier_references,format,item_count,status) VALUES($1,$2,$3,'Product','2028-01-31','["SERIAL-1"]','pdf',1,'generated') RETURNING id,identifier_references`,[company,plant,line])).rows[0];
    const manifest=inserted.id;
    expect(inserted.identifier_references).toEqual(['SERIAL-1']);
    const event=await db.query<any>(`SELECT phase3_transition_print_manifest($1,$2,'queued','queue-1',$3,NULL,now()) AS result`,[company,manifest,actor]);
    expect(event.rows[0].result.status).toBe('queued');
    const replay=await db.query<any>(`SELECT phase3_transition_print_manifest($1,$2,'queued','queue-1',$3,NULL,now()) AS result`,[company,manifest,actor]);
    expect(replay.rows[0].result.duplicate).toBe(true);
    await expect(db.query(`INSERT INTO plant_production_lines(company_id,plant_id,name) VALUES($1,$2,'Line 1')`,[company,plant])).rejects.toThrow();
  });
  it('keeps lines under the selected company and plant',async()=>{
    const otherCompany='00000000-0000-4000-8000-000000000711';
    const otherPlant='00000000-0000-4000-8000-000000000712';
    await db.query(`INSERT INTO companies VALUES($1)`,[otherCompany]);
    await db.query(`INSERT INTO plants VALUES($1,$2)`,[otherPlant,otherCompany]);
    await db.query(`INSERT INTO plant_production_lines(company_id,plant_id,name) VALUES($1,$2,'Line 1')`,[otherCompany,otherPlant]);
    const owned=await db.query<any>(`SELECT name FROM plant_production_lines WHERE company_id=$1 AND plant_id=$2`,[company,plant]);
    expect(owned.rows).toHaveLength(1);
    await expect(db.query(`INSERT INTO plant_production_lines(company_id,plant_id,name) VALUES($1,$2,'Invalid')`,[company,otherPlant])).rejects.toThrow();
  });
});
