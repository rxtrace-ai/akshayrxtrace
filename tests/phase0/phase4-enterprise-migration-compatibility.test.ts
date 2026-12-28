import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const priorMigration = readFileSync(
  'supabase/migrations/20270104010000_print_center_lines_queue.sql',
  'utf8',
);
const phase4Migration = readFileSync(
  'supabase/migrations/20270105010000_phase4_enterprise_structure.sql',
  'utf8',
);
const completionMigration = readFileSync(
  'supabase/migrations/20270106010000_phase41_enterprise_completion.sql',
  'utf8',
);

describe('Phase 4.1 migration compatibility', () => {
  it('uses the existing production line primary key for references', () => {
    expect(priorMigration).toMatch(/id\s+uuid\s+PRIMARY\s+KEY/i);
    expect(priorMigration).toMatch(/UNIQUE\s*\(\s*company_id\s*,\s*plant_id\s*,\s*id\s*\)/i);
    expect(priorMigration).toMatch(/UNIQUE\s*\(\s*company_id\s*,\s*plant_id\s*,\s*name\s*\)/i);

    const lineReferences = phase4Migration.match(
      /REFERENCES\s+public\.plant_production_lines\s*\(([^)]+)\)/gi,
    ) ?? [];
    expect(lineReferences.length).toBeGreaterThan(0);
    expect(lineReferences.every((reference) => /\(\s*id\s*\)/i.test(reference))).toBe(true);
    expect(phase4Migration).not.toMatch(/CREATE\s+UNIQUE\s+INDEX[^;]*ON\s+public\.plant_production_lines\s*\(\s*company_id\s*,\s*id\s*\)/i);
  });

  it('keeps tenant columns and existing tables while updating foreign keys', () => {
    expect(phase4Migration).toMatch(/ALTER\s+TABLE\s+public\.plant_production_lines/i);
    expect(phase4Migration).toMatch(/ALTER\s+TABLE\s+public\.aggregation_sessions\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+production_line_id/i);
    expect(phase4Migration).toMatch(/ALTER\s+TABLE\s+public\.shipments[\s\S]*?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+production_line_id/i);
    expect(phase4Migration).toMatch(/FOREIGN\s+KEY\s*\(\s*production_line_id\s*\)\s*REFERENCES\s+public\.plant_production_lines\s*\(\s*id\s*\)/i);
    expect(phase4Migration).not.toMatch(/\bDROP\s+TABLE\b|\bCREATE\s+TABLE\s+public\.(?:plant_production_lines|aggregation_sessions|shipments)\b/i);
  });

  it('adds seat-line assignments with primary-key foreign keys and retains plant assignments', () => {
    expect(completionMigration).toMatch(/seat_id\s+uuid\s+NOT\s+NULL\s+REFERENCES\s+public\.seats\s*\(id\)/i);
    expect(completionMigration).toMatch(/plant_id\s+uuid\s+NOT\s+NULL\s+REFERENCES\s+public\.plants\s*\(id\)/i);
    expect(completionMigration).toMatch(/production_line_id\s+uuid\s+NOT\s+NULL\s+REFERENCES\s+public\.plant_production_lines\s*\(id\)/i);
    expect(completionMigration).toMatch(/ACTIVE_PLANT_ASSIGNMENT_REQUIRED/);
    expect(completionMigration).not.toMatch(/DROP\s+TABLE\s+public\.seat_plant_assignments/i);
  });
});

describe('seat-line assignment migration constraints', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000701';
  const otherCompany = '00000000-0000-4000-8000-000000000711';
  const plant = '00000000-0000-4000-8000-000000000702';
  const otherPlant = '00000000-0000-4000-8000-000000000712';
  const seat = '00000000-0000-4000-8000-000000000703';
  const line = '00000000-0000-4000-8000-000000000704';
  const otherLine = '00000000-0000-4000-8000-000000000714';

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies(id uuid PRIMARY KEY);
      CREATE TABLE plants(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id));
      CREATE TABLE seats(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id));
      CREATE TABLE plant_production_lines(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), plant_id uuid NOT NULL REFERENCES plants(id));
      CREATE TABLE seat_plant_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id), seat_id uuid NOT NULL REFERENCES seats(id), plant_id uuid NOT NULL REFERENCES plants(id), status text NOT NULL CHECK(status IN ('active','deactivated')));
      -- Model the earlier Phase 4.1 table, which existed without its plant_id FK.
      CREATE TABLE seat_line_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id), seat_id uuid NOT NULL REFERENCES seats(id), plant_id uuid NOT NULL, production_line_id uuid NOT NULL REFERENCES plant_production_lines(id), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','deactivated')), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO companies VALUES ('${company}'),('${otherCompany}');
      INSERT INTO plants VALUES ('${plant}','${company}'),('${otherPlant}','${otherCompany}');
      INSERT INTO seats VALUES ('${seat}','${company}');
      INSERT INTO plant_production_lines VALUES ('${line}','${company}','${plant}'),('${otherLine}','${otherCompany}','${otherPlant}');
      INSERT INTO seat_plant_assignments(company_id,seat_id,plant_id,status) VALUES ('${company}','${seat}','${plant}','active');`);
    await db.exec(completionMigration);
  }, 30000);
  afterAll(async () => await db?.close());

  it('keeps the existing plant assignment and allows a valid line assignment', async () => {
    await db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, seat, plant, line]);
    await db.query(`UPDATE seat_line_assignments SET status='deactivated' WHERE seat_id=$1 AND production_line_id=$2`, [seat, line]);
    await db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, seat, plant, line]);
    const history = await db.query<any>(`SELECT status FROM seat_line_assignments WHERE seat_id=$1 ORDER BY created_at,id`, [seat]);
    expect(history.rows.map((row) => row.status)).toContain('deactivated');
    expect(history.rows.filter((row) => row.status === 'active')).toHaveLength(1);
    const rows = await db.query<any>(`SELECT status FROM seat_plant_assignments WHERE seat_id=$1`, [seat]);
    expect(rows.rows).toEqual([{ status: 'active' }]);
  });

  it('rejects cross-plant and cross-company lines and duplicate active assignments', async () => {
    await expect(db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, seat, plant, otherLine])).rejects.toThrow();
    await expect(db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, seat, otherPlant, line])).rejects.toThrow();
    await expect(db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, seat, plant, line])).rejects.toThrow();
  });

  it('requires an active seat-to-plant assignment before assigning a line', async () => {
    const newSeat = '00000000-0000-4000-8000-000000000705';
    await db.query(`INSERT INTO seats VALUES ($1,$2)`, [newSeat, company]);
    await expect(db.query(`INSERT INTO seat_line_assignments(company_id,seat_id,plant_id,production_line_id) VALUES ($1,$2,$3,$4)`, [company, newSeat, plant, line])).rejects.toThrow(/ACTIVE_PLANT_ASSIGNMENT_REQUIRED/);
  });
});
