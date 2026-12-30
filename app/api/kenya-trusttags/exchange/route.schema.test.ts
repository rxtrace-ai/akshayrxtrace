import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ admin: null as any }));

vi.mock('@/lib/phase1/auth', () => ({
  phase1Context: async () => ({ context: { userId: '00000000-0000-4000-8000-000000000903', companyId: '00000000-0000-4000-8000-000000000901', isOwner: false, seatRole: 'company_admin' } }),
  hasPermission: (_context: any, permission: string) => ['export.epcis', 'regulatory.export'].includes(permission),
  hasEnterprisePermission: (role: string, permission: string) => role === 'company_admin' && ['export.epcis', 'regulatory.export', 'regulatory.import', 'audit.view'].includes(permission),
  normalizeEnterpriseRole: (role: string) => role === 'company_admin' ? 'company_admin' : null,
  canUsePlant: async () => true,
  canUseLine: async () => true,
}));

vi.mock('@/lib/supabase/admin', () => ({ getSupabaseAdmin: () => state.admin }));

class PGliteQuery {
  private columns = '*';
  private filters: Array<{ column: string; operator: '=' | 'IS NULL' | 'IN'; value?: any }> = [];
  private orderBy: string | null = null;
  private ascending = true;
  private limitValue: number | null = null;
  private offsetValue = 0;

  constructor(private db: PGlite, private table: string) {}

  select(columns: string) { this.columns = columns; return this; }
  eq(column: string, value: any) { this.filters.push({ column, operator: '=', value }); return this; }
  is(column: string, value: any) {
    if (value === null) this.filters.push({ column, operator: 'IS NULL' });
    else this.filters.push({ column, operator: '=', value });
    return this;
  }
  in(column: string, value: any[]) { this.filters.push({ column, operator: 'IN', value }); return this; }
  order(column: string, options?: { ascending?: boolean }) { this.orderBy = column; this.ascending = options?.ascending !== false; return this; }
  limit(value: number) { this.limitValue = value; return this; }

  async range(from: number, to: number) {
    this.offsetValue = from;
    this.limitValue = Math.max(0, to - from + 1);
    return this.execute();
  }

  async maybeSingle() {
    const result = await this.execute();
    return { data: result.data?.[0] || null, error: result.error };
  }

  then(resolve: (value: any) => unknown, reject: (reason: unknown) => unknown) {
    return this.execute().then(resolve, reject);
  }

  private async execute() {
    const parameters: any[] = [];
    const clauses = this.filters.map((filter) => {
      if (filter.operator === 'IS NULL') return `${filter.column} IS NULL`;
      if (filter.operator === 'IN') {
        if (!filter.value.length) return 'FALSE';
        parameters.push(...filter.value);
        const refs = filter.value.map((_: unknown, index: number) => `$${parameters.length - filter.value.length + index + 1}`);
        return `${filter.column} IN (${refs.join(',')})`;
      }
      parameters.push(filter.value);
      return `${filter.column} = $${parameters.length}`;
    });
    let sql = `SELECT ${this.columns} FROM public.${this.table}`;
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    if (this.orderBy) sql += ` ORDER BY ${this.orderBy} ${this.ascending ? 'ASC' : 'DESC'}`;
    if (this.limitValue !== null) {
      parameters.push(this.limitValue);
      sql += ` LIMIT $${parameters.length}`;
    }
    if (this.offsetValue) {
      parameters.push(this.offsetValue);
      sql += ` OFFSET $${parameters.length}`;
    }
    try {
      const result = await this.db.query(sql, parameters);
      return { data: result.rows, error: null };
    } catch (error: any) {
      return { data: null, error: { code: error?.code || 'SQL_ERROR' } };
    }
  }
}

function pgliteAdmin(db: PGlite) {
  return {
    from: (table: string) => new PGliteQuery(db, table),
    rpc: async (name: string, args: Record<string, string>) => {
      if (name !== 'bootstrap_kenya_trusttags_company') return { data: null, error: { code: 'RPC_NOT_FOUND' } };
      try {
        const result = await db.query<any>('SELECT public.bootstrap_kenya_trusttags_company($1,$2) AS result', [args.p_company_id, args.p_actor_id]);
        return { data: result.rows[0]?.result ?? null, error: null };
      } catch (error: any) {
        return { data: null, error: { code: error?.code || 'SQL_ERROR' } };
      }
    },
  };
}

describe('Kenya / TrustTags GET against migration schema', () => {
  let db: PGlite;
  const company = '00000000-0000-4000-8000-000000000901';
  const actor = '00000000-0000-4000-8000-000000000903';

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE companies (id uuid PRIMARY KEY);
      INSERT INTO companies VALUES ('${company}');
      CREATE TABLE skus (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id),
        sku_code text NOT NULL, sku_name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz DEFAULT now(), deleted_at timestamptz, gtin text
      );
      CREATE TABLE labels_units (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id),
        sku_id uuid, gtin text, batch text, mfd text, expiry text, created_at timestamptz NOT NULL DEFAULT now(),
        generation_batch_id uuid, plant_id uuid, production_line_id uuid
      );
      CREATE TABLE shipments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id), plant_id uuid, production_line_id uuid,
        shipment_number text NOT NULL, request_id text NOT NULL, request_hash text NOT NULL, destination_name text NOT NULL,
        destination_gln text, country_code text, profile_key text, status text NOT NULL DEFAULT 'draft', created_by uuid NOT NULL,
        dispatched_at timestamptz, received_at timestamptz, received_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id)
      );
      CREATE TABLE company_compliance_profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id),
        country_code text NOT NULL, profile_key text NOT NULL, enabled boolean NOT NULL DEFAULT false,
        config jsonb NOT NULL DEFAULT '{}'::jsonb, created_by uuid, updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE regulatory_integrations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies(id), provider_key text NOT NULL,
        country_code text NOT NULL, mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox','production')),
        enabled boolean NOT NULL DEFAULT false, endpoint_url text, credential_ciphertext text,
        protocol_confirmed boolean NOT NULL DEFAULT false,
        connection_status text NOT NULL DEFAULT 'not_connected' CHECK (connection_status IN ('not_connected','configured','verified','error')),
        connection_checked_at timestamptz, created_by uuid, updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,provider_key)
      );
      INSERT INTO shipments (id,company_id,shipment_number,request_id,request_hash,destination_name,country_code,created_by)
      VALUES ('00000000-0000-4000-8000-000000000904','${company}','KE-SHIP-001','ship-request-001','hash','Nairobi','KE','${actor}');
    `);
    await db.exec(readFileSync('supabase/migrations/20270112010000_kenya_trusttags_file_exchange.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20270114010000_kenya_trusttags_bootstrap.sql', 'utf8'));
    state.admin = pgliteAdmin(db);
  }, 30000);

  afterAll(async () => { await db?.close(); });

  it('loads shipment options against the confirmed deployed shipment columns and returns 200', async () => {
    const { GET } = await import('./route');
    const response = await GET(new Request('http://localhost/api/kenya-trusttags/exchange'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.configuration).toMatchObject({ status: 'file_exchange_ready', provider_key: 'trusttags', mode: 'file_exchange' });
    expect(body.adapterProfile).toMatchObject({ profile_key: 'kenya-configurable-v1', adapter_version: 'ke-1.0.0' });
    expect(body.fileProfile).toMatchObject({ version: 'trusttags-csv-v1' });
    expect(body.shipments).toMatchObject([{ id: '00000000-0000-4000-8000-000000000904', shipment_number: 'KE-SHIP-001', destination_name: 'Nairobi', status: 'draft' }]);
  }, 30000);
});
