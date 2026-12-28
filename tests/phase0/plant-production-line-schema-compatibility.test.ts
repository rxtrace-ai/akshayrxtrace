import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  'supabase/migrations/20270108010000_plant_production_line_schema_compatibility.sql',
  'utf8',
);

async function legacyLineTable(db: PGlite, rows = '') {
  await db.exec(`
    CREATE TABLE public.plant_production_lines (
      id uuid PRIMARY KEY,
      company_id uuid NOT NULL,
      plant_id uuid NOT NULL,
      name text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ${rows}
  `);
}

describe('production-line schema compatibility migration', () => {
  it('adds nullable line metadata and enforces code uniqueness per company and plant', async () => {
    const db = new PGlite();
    try {
      await legacyLineTable(db, `INSERT INTO public.plant_production_lines (id,company_id,plant_id,name) VALUES
        ('00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000301','Packing');`);
      await db.exec(migration);
      const existing = await db.query<any>(`SELECT name,is_active,line_code,description FROM public.plant_production_lines`);
      expect(existing.rows).toEqual([{ name: 'Packing', is_active: true, line_code: null, description: null }]);
      await db.query(`INSERT INTO public.plant_production_lines (id,company_id,plant_id,name,line_code) VALUES ($1,$2,$3,'Cartoning','LN-1')`, ['00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000301']);
      await expect(db.query(`INSERT INTO public.plant_production_lines (id,company_id,plant_id,name,line_code) VALUES ($1,$2,$3,'Duplicate','ln-1')`, ['00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000301'])).rejects.toThrow();
      await db.query(`INSERT INTO public.plant_production_lines (id,company_id,plant_id,name,line_code) VALUES ($1,$2,$3,'Other plant','ln-1')`, ['00000000-0000-4000-8000-000000000104','00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000302']);
      await db.query(`INSERT INTO public.plant_production_lines (id,company_id,plant_id,name,line_code) VALUES ($1,$2,$3,'Other company','ln-1')`, ['00000000-0000-4000-8000-000000000105','00000000-0000-4000-8000-000000000202','00000000-0000-4000-8000-000000000301']);
    } finally {
      await db.close();
    }
  });

  it('keeps existing duplicate codes and skips the unique index safely', async () => {
    const db = new PGlite();
    try {
      await legacyLineTable(db, `ALTER TABLE public.plant_production_lines ADD COLUMN line_code text;
        INSERT INTO public.plant_production_lines (id,company_id,plant_id,name,line_code) VALUES
        ('00000000-0000-4000-8000-000000000111','00000000-0000-4000-8000-000000000211','00000000-0000-4000-8000-000000000311','One','same'),
        ('00000000-0000-4000-8000-000000000112','00000000-0000-4000-8000-000000000211','00000000-0000-4000-8000-000000000311','Two','SAME');`);
      await db.exec(migration);
      const rows = await db.query<any>(`SELECT name,line_code,description FROM public.plant_production_lines ORDER BY name`);
      expect(rows.rows).toEqual([
        { name: 'One', line_code: 'same', description: null },
        { name: 'Two', line_code: 'SAME', description: null },
      ]);
      const index = await db.query<any>(`SELECT to_regclass('public.plant_production_lines_code_key') AS name`);
      expect(index.rows[0].name).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('only alters the existing table and matches the API table and fields', () => {
    const api = readFileSync('app/api/user/plants/lines/route.ts', 'utf8');
    expect(migration).toMatch(/ALTER\s+TABLE\s+public\.plant_production_lines/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS line_code text/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS description text/i);
    expect(migration).not.toMatch(/DROP\s+TABLE|CREATE\s+TABLE\s+public\.plant_production_lines/i);
    expect(api).toContain("from('plant_production_lines')");
    expect(api).toContain('line_code');
    expect(api).toContain('description');
  });
});
