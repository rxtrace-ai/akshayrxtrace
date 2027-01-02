import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LABELS_UNIT_INSERT_COLUMNS, toLabelsUnitInsertRow } from './unitInsert';

const companyId = '00000000-0000-4000-8000-000000000101';
const skuMasterId = '00000000-0000-4000-8000-000000000102';
const generationBatchId = '00000000-0000-4000-8000-000000000103';
const importSessionId = '00000000-0000-4000-8000-000000000104';
const plantId = '00000000-0000-4000-8000-000000000105';
const lineId = '00000000-0000-4000-8000-000000000106';

function requiredSql(source: string, expression: RegExp, label: string) {
  const match = source.match(expression);
  if (!match) throw new Error(`Missing ${label} in the schema source`);
  return match[0];
}

describe('ERP label insert projection against migrated labels_units schema', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    const catalog = readFileSync('tests/phase0/fixtures/catalog-public-tables.sql', 'utf8');
    const operationalContextMigration = readFileSync('supabase/migrations/20270117010000_phase52_shared_operational_context.sql', 'utf8');
    const importTraceabilityMigration = readFileSync('supabase/migrations/20270122010000_imported_unit_traceability.sql', 'utf8');
    const labelsUnitsTable = requiredSql(catalog, /CREATE TABLE public\."labels_units" \([\s\S]*?\n\);/, 'catalog labels_units table')
      .replace('uuid_generate_v4()', 'gen_random_uuid()');
    const operationalColumns = requiredSql(operationalContextMigration,
      /ALTER TABLE public\.labels_units\s+ADD COLUMN IF NOT EXISTS plant_id uuid,\s+ADD COLUMN IF NOT EXISTS production_line_id uuid;/,
      'Phase 5.2 labels_units columns');
    const importSessionColumn = requiredSql(importTraceabilityMigration,
      /ALTER TABLE public\.labels_units\s+ADD COLUMN IF NOT EXISTS import_session_id uuid;/,
      'import traceability labels_units column');

    // Use the captured migrated catalog table definition and the exact later ALTERs.
    // PGlite lacks uuid-ossp, so only the default UUID function is substituted.
    await db.exec(`CREATE TYPE public.code_mode_enum AS ENUM ('GS1','PIC');
      CREATE FUNCTION public.uuid_generate_v4() RETURNS uuid LANGUAGE sql VOLATILE AS $$ SELECT gen_random_uuid() $$;`);
    await db.exec(labelsUnitsTable);
    await db.exec(operationalColumns);
    await db.exec(importSessionColumn);
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('inserts the explicit allowed columns and rejects snapshot-only sku_code at the real table boundary', async () => {
    const source = {
      company_id: companyId,
      sku_id: null,
      unit_sku_master_id: skuMasterId,
      generation_batch_id: generationBatchId,
      import_session_id: importSessionId,
      plant_id: plantId,
      production_line_id: lineId,
      sku_code: 'SKU1',
      gtin: '09506000134352',
      batch: 'LOT-1',
      mfd: '2025-01-02',
      expiry: '2027-01-02',
      mrp: '12.50',
      serial: 'TT-1',
      gs1_payload: '0109506000134352112501021727010210LOT-1\u001d21TT-1',
      code_mode: 'GS1',
      payload: '0109506000134352112501021727010210LOT-1\u001d21TT-1',
    };
    const insertRow = toLabelsUnitInsertRow(source);
    const tableColumns = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='labels_units'`);

    expect(tableColumns.rows.map((row) => row.column_name)).not.toContain('sku_code');
    expect(Object.keys(insertRow)).toEqual([...LABELS_UNIT_INSERT_COLUMNS]);
    expect(Object.keys(insertRow).every((column) => tableColumns.rows.some((row) => row.column_name === column))).toBe(true);

    const inserted = await db.query<{ serial: string; mrp: string; payload: string }>(
      `INSERT INTO public.labels_units (${LABELS_UNIT_INSERT_COLUMNS.join(',')})
       VALUES (${LABELS_UNIT_INSERT_COLUMNS.map((_, index) => `$${index + 1}`).join(',')})
       RETURNING serial,mrp,payload`,
      LABELS_UNIT_INSERT_COLUMNS.map((column) => insertRow[column]),
    );
    expect(inserted.rows).toEqual([{
      serial: 'TT-1', mrp: '12.50', payload: '0109506000134352112501021727010210LOT-1\u001d21TT-1',
    }]);

    await expect(db.query('INSERT INTO public.labels_units (sku_code) VALUES ($1)', ['SKU1']))
      .rejects.toThrow(/column "sku_code" of relation "labels_units" does not exist/i);
  });
});
