import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  'supabase/migrations/20270107010000_plant_management_schema_compatibility.sql',
  'utf8',
);
const api = readFileSync('app/api/user/plants/route.ts', 'utf8');
const linesApi = readFileSync('app/api/user/plants/lines/route.ts', 'utf8');
const ui = readFileSync('app/dashboard/plants/page.tsx', 'utf8');

async function createLegacyPlantsTable(db: PGlite, plantRows = '') {
  await db.exec(`
    CREATE TABLE plants (
      id uuid PRIMARY KEY,
      company_id uuid NOT NULL,
      name text NOT NULL,
      street_address text NOT NULL,
      city_state text NOT NULL,
      location_description text,
      status text NOT NULL,
      activated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      normalized_name text GENERATED ALWAYS AS (lower(btrim(name))) STORED
    );
    ${plantRows}
  `);
}

describe('Plant Management schema compatibility', () => {
  it('adds nullable metadata fields without replacing or changing existing plant records', async () => {
    const db = new PGlite();
    try {
      await createLegacyPlantsTable(db, `
        INSERT INTO plants (id, company_id, name, street_address, city_state, location_description, status)
        VALUES ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011', 'North', '1 Main', 'Pune / MH', 'Site A', 'active');
      `);
      await db.exec(migration);
      const row = await db.query<any>(`SELECT * FROM plants`);
      expect(row.rows[0]).toMatchObject({
        name: 'North', street_address: '1 Main', city_state: 'Pune / MH',
        location_description: 'Site A', status: 'active', normalized_name: 'north',
        plant_code: null, timezone: null, contact_email: null,
      });
      const columns = await db.query<any>(`
        SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_name = 'plants' AND column_name IN ('plant_code', 'timezone', 'contact_email')
      `);
      expect(columns.rows).toHaveLength(3);
      expect(columns.rows.every((column) => column.data_type === 'text' && column.is_nullable === 'YES')).toBe(true);
      await db.query(`UPDATE plants SET plant_code='NORTH-1', timezone='Asia/Kolkata', contact_email='ops@example.com' WHERE id=$1`, ['00000000-0000-4000-8000-000000000001']);
      await db.query(`INSERT INTO plants (id, company_id, name, street_address, city_state, status, plant_code) VALUES ($1,$2,'South','2 Main','Pune / MH','active','SOUTH-1')`, ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000011']);
      await expect(db.query(`INSERT INTO plants (id, company_id, name, street_address, city_state, status, plant_code) VALUES ($1,$2,'Duplicate','3 Main','Pune / MH','active','north-1')`, ['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000011'])).rejects.toThrow();
      await db.query(`INSERT INTO plants (id, company_id, name, street_address, city_state, status, plant_code) VALUES ($1,$2,'Other tenant','4 Main','Pune / MH','active','north-1')`, ['00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000012']);
    } finally {
      await db.close();
    }
  });

  it('preserves legacy rows and skips the code index when existing company codes conflict', async () => {
    const db = new PGlite();
    try {
      await createLegacyPlantsTable(db, `
        ALTER TABLE plants ADD COLUMN plant_code text;
        INSERT INTO plants (id, company_id, name, street_address, city_state, status, plant_code) VALUES
          ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000031', 'One', '1 Main', 'Pune', 'active', 'same'),
          ('00000000-0000-4000-8000-000000000022', '00000000-0000-4000-8000-000000000031', 'Two', '2 Main', 'Pune', 'active', 'SAME');
      `);
      await db.exec(migration);
      const rows = await db.query<any>(`SELECT name, plant_code, timezone, contact_email FROM plants ORDER BY name`);
      expect(rows.rows).toEqual([
        { name: 'One', plant_code: 'same', timezone: null, contact_email: null },
        { name: 'Two', plant_code: 'SAME', timezone: null, contact_email: null },
      ]);
      const index = await db.query<any>(`SELECT to_regclass('public.plants_company_code_key') AS name`);
      expect(index.rows[0].name).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('keeps API/UI fields aligned and production-line lookup company scoped', () => {
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS plant_code text/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS timezone text/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS contact_email text/i);
    expect(migration).not.toMatch(/DROP\s+TABLE|CREATE\s+TABLE\s+public\.plants/i);
    for (const field of ['plant_code', 'street_address', 'city_state', 'timezone', 'contact_email', 'location_description']) {
      expect(api).toContain(field);
      expect(ui).toContain(field);
    }
    expect(api).toMatch(/\.eq\(['"]company_id['"],\s*context\.companyId\)/);
    expect(linesApi).toMatch(/\.eq\(['"]company_id['"],\s*context\.companyId\)/);
    expect(ui).not.toContain('address: form.street_address');
  });
});
