import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const oldMigrationPath = 'supabase/migrations/20270119010000_shipment_manifests_and_atomic_content.sql';
const newMigrationPath = 'supabase/migrations/20270120010000_packaging_insert_guard_record_safety.sql';
const companyId = '00000000-0000-4000-8000-000000000101';
let db: PGlite;

async function installOldFunctionAndTriggers() {
  const source = readFileSync(oldMigrationPath, 'utf8');
  const start = source.indexOf('CREATE OR REPLACE FUNCTION public.prevent_shipped_packaging_mutation()');
  const finish = source.indexOf('\n$function$;', start) + '\n$function$;'.length;
  if (start < 0 || finish < '\n$function$;'.length) throw new Error('Could not locate the applied packaging guard definition');
  await db.exec(source.slice(start, finish));
  await db.exec(`
    CREATE TRIGGER shipment_pallets_content_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.pallets
      FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
    CREATE TRIGGER shipment_cartons_content_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.cartons
      FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
    CREATE TRIGGER shipment_boxes_content_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.boxes
      FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
    CREATE TRIGGER shipment_units_content_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.labels_units
      FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
  `);
}

async function insertUnparented(id: number) {
  const value = `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
  await db.query('INSERT INTO public.pallets(id, company_id, sscc) VALUES ($1,$2,$3)', [value, companyId, `p-${id}`]);
  await db.query('INSERT INTO public.cartons(id, company_id, pallet_id, sscc) VALUES ($1,$2,NULL,$3)', [value, companyId, `c-${id}`]);
  await db.query('INSERT INTO public.boxes(id, company_id, carton_id, pallet_id, sscc) VALUES ($1,$2,NULL,NULL,$3)', [value, companyId, `b-${id}`]);
  await db.query('INSERT INTO public.labels_units(id, company_id, box_id, serial) VALUES ($1,$2,NULL,$3)', [value, companyId, `u-${id}`]);
}

async function insertOneUnparented(table: 'pallets' | 'cartons' | 'boxes' | 'labels_units', id: number) {
  const value = `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
  if (table === 'pallets') return db.query('INSERT INTO public.pallets(id, company_id, sscc) VALUES ($1,$2,$3)', [value, companyId, `p-${id}`]);
  if (table === 'cartons') return db.query('INSERT INTO public.cartons(id, company_id, pallet_id, sscc) VALUES ($1,$2,NULL,$3)', [value, companyId, `c-${id}`]);
  if (table === 'boxes') return db.query('INSERT INTO public.boxes(id, company_id, carton_id, pallet_id, sscc) VALUES ($1,$2,NULL,NULL,$3)', [value, companyId, `b-${id}`]);
  return db.query('INSERT INTO public.labels_units(id, company_id, box_id, serial) VALUES ($1,$2,NULL,$3)', [value, companyId, `u-${id}`]);
}

describe('forward packaging insert guard migration against PostgreSQL', () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      CREATE TABLE public.shipment_pallets (company_id uuid NOT NULL, pallet_id uuid NOT NULL, released_at timestamptz);
      CREATE TABLE public.pallets (id uuid PRIMARY KEY, company_id uuid NOT NULL, sscc text NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.cartons (id uuid PRIMARY KEY, company_id uuid NOT NULL, pallet_id uuid, sscc text NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.boxes (id uuid PRIMARY KEY, company_id uuid NOT NULL, carton_id uuid, pallet_id uuid, sscc text NOT NULL, generation_batch_id uuid);
      CREATE TABLE public.labels_units (id uuid PRIMARY KEY, company_id uuid NOT NULL, box_id uuid, serial text, generation_batch_id uuid);
      INSERT INTO public.companies VALUES ('${companyId}');
    `);
    await installOldFunctionAndTriggers();
  });
  afterAll(async () => { await db.close(); });

  it('reproduces the applied guard failure and permits every unparented packaging insert after the forward fix', async () => {
    const tables = ['pallets', 'cartons', 'boxes', 'labels_units'] as const;
    const oldFailures: Array<{ table: string; message: string }> = [];
    for (const [index, table] of tables.entries()) {
      try { await insertOneUnparented(table, 1 + index); }
      catch (error: any) { oldFailures.push({ table, message: String(error?.message || error) }); }
    }
    expect(oldFailures.map((failure) => failure.table)).toContain('labels_units');
    expect(oldFailures.map((failure) => failure.message).join('\n')).toMatch(/record .*new.* has no field/i);

    await db.exec(readFileSync(newMigrationPath, 'utf8'));
    for (const [index, table] of tables.entries()) await expect(insertOneUnparented(table, 101 + index)).resolves.toBeDefined();
  });

  it('adds the restricted reconciliation evidence fields for new operations', async () => {
    await db.exec(`CREATE TABLE public.generation_operations (id uuid PRIMARY KEY);`);
    await db.exec(readFileSync('supabase/migrations/20270120020000_generation_operation_background_reconciliation.sql', 'utf8'));
    const result = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'generation_operations'`);
    expect(result.rows.map((row) => row.column_name)).toEqual(expect.arrayContaining(['request_body', 'reconciliation_checked_at']));
  });
});
