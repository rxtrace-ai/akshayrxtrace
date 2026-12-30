import { Pool } from "pg";
import { parseGS1 } from "@/lib/parseGS1";
import { fail, ok } from "@/lib/api/response";
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canAccessTraceCode, hasPermission, phase1Context } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const rawConnectionString = process.env.DATABASE_URL?.trim();
const parsedConnectionString = rawConnectionString
  ? new URL(rawConnectionString)
  : null;

if (parsedConnectionString) {
  parsedConnectionString.searchParams.delete("sslmode");
  parsedConnectionString.searchParams.delete("ssl");
  parsedConnectionString.searchParams.delete("sslcert");
  parsedConnectionString.searchParams.delete("sslkey");
  parsedConnectionString.searchParams.delete("sslrootcert");
}

const connectionString = parsedConnectionString?.toString();
const databaseSslCa = process.env.DATABASE_SSL_CA?.trim();
const databaseSslCaBase64 = process.env.DATABASE_SSL_CA_BASE64?.trim();
const resolvedSslCa =
  databaseSslCaBase64 && databaseSslCaBase64.length > 0
    ? Buffer.from(databaseSslCaBase64, "base64").toString("utf8")
    : databaseSslCa;

let pool: Pool | null = null;

if (connectionString) {
  if (!(global as any)._rxtrace_pool) {
    (global as any)._rxtrace_pool = new Pool({
      connectionString,
      max: 3,
      ssl: resolvedSslCa
        ? {
            rejectUnauthorized: true,
            ca: resolvedSslCa,
          }
        : {
            rejectUnauthorized: true,
          },
    });
  }

  pool = (global as any)._rxtrace_pool;
}

type ExtractedIdentifiers = {
  raw: string;
  sscc: string | null;
  serial: string | null;
};

type TraceabilityRow = {
  match_type: "UNIT" | "BOX" | "CARTON" | "PALLET";
  serial: string | null;
  box_sscc: string | null;
  carton_sscc: string | null;
  pallet_sscc: string | null;
  box_id: string | null;
  carton_id: string | null;
  pallet_id: string | null;
  units_in_box: number | null;
  boxes_in_carton: number | null;
  cartons_in_pallet: number | null;
  units_in_carton: number | null;
  boxes_in_pallet: number | null;
  units_in_pallet: number | null;
};

async function loadAllRows(makeQuery: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await makeQuery(offset, offset + 999);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

async function loadTraceDetails(companyId: string, row: TraceabilityRow, identifiers: ExtractedIdentifiers) {
  const admin = getSupabaseAdmin();
  let unit: any = null;
  let box: any = null;
  let carton: any = null;
  let pallet: any = null;
  if (row.match_type === 'UNIT') {
    const result = await admin.from('labels_units').select('*').eq('company_id', companyId).eq('serial', row.serial).maybeSingle();
    unit = result.data;
    if (unit?.box_id) box = (await admin.from('boxes').select('*').eq('company_id', companyId).eq('id', unit.box_id).maybeSingle()).data;
  } else if (row.match_type === 'BOX') {
    const query = admin.from('boxes').select('*').eq('company_id', companyId);
    box = (await (row.box_id ? query.eq('id', row.box_id) : query.eq('sscc', identifiers.sscc || identifiers.raw)).maybeSingle()).data;
  } else if (row.match_type === 'CARTON') {
    const query = admin.from('cartons').select('*').eq('company_id', companyId);
    carton = (await (row.carton_id ? query.eq('id', row.carton_id) : query.eq('sscc', identifiers.sscc || identifiers.raw)).maybeSingle()).data;
  } else {
    const query = admin.from('pallets').select('*').eq('company_id', companyId);
    pallet = (await (row.pallet_id ? query.eq('id', row.pallet_id) : query.eq('sscc', identifiers.sscc || identifiers.raw)).maybeSingle()).data;
  }
  const cartonId = row.carton_id || box?.carton_id || null;
  if (!carton && cartonId) carton = (await admin.from('cartons').select('*').eq('company_id', companyId).eq('id', cartonId).maybeSingle()).data;
  const palletId = row.pallet_id || carton?.pallet_id || box?.pallet_id || null;
  if (!pallet && palletId) pallet = (await admin.from('pallets').select('*').eq('company_id', companyId).eq('id', palletId).maybeSingle()).data;
  const boxId = row.box_id || box?.id || null;
  const currentCartonId = carton?.id || (row.match_type === 'CARTON' ? carton?.id : null);
  let boxes: any[] = box ? [box] : [];
  if (currentCartonId) boxes = await loadAllRows((from, to) => admin.from('boxes').select('*').eq('company_id', companyId).eq('carton_id', currentCartonId).range(from, to));
  let cartons: any[] = carton ? [carton] : [];
  if (pallet?.id) cartons = await loadAllRows((from, to) => admin.from('cartons').select('*').eq('company_id', companyId).eq('pallet_id', pallet.id).range(from, to));
  if (pallet?.id) {
    const palletCartonIds = cartons.map((item) => item.id);
    boxes = palletCartonIds.length ? await loadAllRows((from, to) => admin.from('boxes').select('*').eq('company_id', companyId).in('carton_id', palletCartonIds).range(from, to)) : [];
  }
  const boxIds = [...new Set([...boxes.map((item) => item.id), ...(boxId ? [boxId] : [])])];
  const units = row.match_type === 'UNIT' && unit ? [unit] : boxIds.length
    ? await loadAllRows((from, to) => admin.from('labels_units').select('*').eq('company_id', companyId).in('box_id', boxIds).range(from, to))
    : [];
  const masterId = unit?.unit_sku_master_id || box?.unit_sku_master_id || carton?.unit_sku_master_id || pallet?.unit_sku_master_id || units[0]?.unit_sku_master_id;
  const master = masterId ? (await admin.from('unit_sku_master').select('sku_code,gtin,batch,expiry').eq('company_id', companyId).eq('id', masterId).maybeSingle()).data : null;
  const skuId = unit?.sku_id || box?.sku_id || carton?.sku_id || pallet?.sku_id || units[0]?.sku_id;
  const sku = !master && skuId ? (await admin.from('skus').select('sku_code').eq('company_id', companyId).eq('id', skuId).maybeSingle()).data : null;
  const scopeRecord = unit || box || carton || pallet || units[0] || {};
  let plantId = scopeRecord.plant_id || null;
  let productionLineId = scopeRecord.production_line_id || null;
  if ((!plantId || !productionLineId) && scopeRecord.generation_batch_id) {
    const batchScope = (await admin.from('code_generation_batches').select('plant_id,production_line_id').eq('company_id', companyId).eq('id', scopeRecord.generation_batch_id).maybeSingle()).data;
    plantId = plantId || batchScope?.plant_id || null;
    productionLineId = productionLineId || batchScope?.production_line_id || null;
  }
  const [{ data: company }, { data: plant }, { data: line }] = await Promise.all([
    admin.from('companies').select('company_name').eq('id', companyId).maybeSingle(),
    plantId ? admin.from('plants').select('name').eq('company_id', companyId).eq('id', plantId).maybeSingle() : Promise.resolve({ data: null }),
    plantId && productionLineId ? admin.from('plant_production_lines').select('name').eq('company_id', companyId).eq('plant_id', plantId).eq('id', productionLineId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const ssccs = [box?.sscc, carton?.sscc, pallet?.sscc, ...boxes.map((item) => item.sscc), ...cartons.map((item) => item.sscc)].filter(Boolean);
  const serials = units.map((item) => item.serial).filter(Boolean);
  const shipments = pallet?.id
    ? (await admin.from('shipment_pallets').select('shipment_id,shipments(id,shipment_number,status,destination_name)').eq('company_id', companyId).eq('pallet_id', pallet.id).order('added_at', { ascending: true })).data || []
    : [];
  const shipmentIds = new Set(shipments.map((item: any) => item.shipment_id));
  const events = await loadAllRows((from, to) => admin.from('traceability_events').select('*').eq('company_id', companyId).order('event_time', { ascending: true }).range(from, to));
  const timeline = events.filter((event) => {
    const payload = event.payload || {};
    if (event.shipment_id && shipmentIds.has(event.shipment_id)) return true;
    if (ssccs.includes(payload['rxtrace:parentCode'])) return true;
    const text = JSON.stringify(payload);
    return [...ssccs, ...serials].some((code) => text.includes(String(code)));
  });
  return {
    hierarchy: { unit, box, carton, pallet, boxes, cartons, units },
    operational_context: { company: company?.company_name || null, plant: plant?.name || null, production_line: line?.name || null },
    product: { sku_code: master?.sku_code || sku?.sku_code || null, gtin: master?.gtin || units[0]?.gtin || null, batch: master?.batch || units[0]?.batch || null, expiry: master?.expiry || units[0]?.expiry || null },
    ssccs: [...new Set(ssccs)].map((value) => ({ value, ai00: `(00)${value}` })),
    timeline,
    shipments: shipments.map((item: any) => item.shipments).filter(Boolean),
  };
}

function extractIdentifiers(input: string): ExtractedIdentifiers {
  const raw = String(input || "").trim();
  if (!raw) {
    return { raw: "", sscc: null, serial: null };
  }

  if (/^\d{18}$/.test(raw)) {
    return { raw, sscc: raw, serial: raw };
  }

  try {
    if (
      raw.includes("(00)") ||
      raw.includes("(21)") ||
      raw.startsWith("00") ||
      raw.startsWith("01")
    ) {
      const parsed = parseGS1(raw);
      return {
        raw,
        sscc: parsed?.sscc || null,
        serial: parsed?.serialNo || raw,
      };
    }
  } catch {}

  return { raw, sscc: null, serial: raw };
}

function toInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildTraceability(row: TraceabilityRow) {
  const counts: Record<string, number> = {};

  if (row.match_type === "UNIT") {
    if (row.units_in_box !== null) counts.units_in_box = row.units_in_box;
    if (row.boxes_in_carton !== null) counts.boxes_in_carton = row.boxes_in_carton;
    if (row.cartons_in_pallet !== null) counts.cartons_in_pallet = row.cartons_in_pallet;
  }

  if (row.match_type === "BOX") {
    if (row.units_in_box !== null) counts.units_in_box = row.units_in_box;
  }

  if (row.match_type === "CARTON") {
    if (row.boxes_in_carton !== null) counts.boxes_in_carton = row.boxes_in_carton;
    if (row.units_in_carton !== null) counts.units_in_carton = row.units_in_carton;
  }

  if (row.match_type === "PALLET") {
    if (row.cartons_in_pallet !== null) counts.cartons_in_pallet = row.cartons_in_pallet;
    if (row.boxes_in_pallet !== null) counts.boxes_in_pallet = row.boxes_in_pallet;
    if (row.units_in_pallet !== null) counts.units_in_pallet = row.units_in_pallet;
  }

  const response: Record<string, unknown> = {
    type: row.match_type,
  };

  if (row.serial) response.serial = row.serial;
  if (row.box_sscc) response.box_sscc = row.box_sscc;
  if (row.carton_sscc) response.carton_sscc = row.carton_sscc;
  if (row.pallet_sscc) response.pallet_sscc = row.pallet_sscc;
  if (Object.keys(counts).length > 0) response.counts = counts;

  return response;
}

const TRACEABILITY_QUERY = `
WITH matched_unit AS (
  SELECT
    1 AS match_priority,
    'UNIT'::text AS match_type,
    u.serial,
    b.sscc AS box_sscc,
    c.sscc AS carton_sscc,
    p.sscc AS pallet_sscc,
    u.box_id,
    b.carton_id,
    p.id AS pallet_id
  FROM labels_units u
  LEFT JOIN boxes b
    ON b.id = u.box_id
   AND b.company_id = $4::uuid
  LEFT JOIN cartons c
    ON c.id = b.carton_id
   AND c.company_id = $4::uuid
  LEFT JOIN pallets p
    ON p.id = COALESCE(c.pallet_id, b.pallet_id)
   AND p.company_id = $4::uuid
  WHERE u.company_id = $4::uuid
    AND ($3::text IS NOT NULL AND u.serial = $3::text)
),
matched_box AS (
  SELECT
    2 AS match_priority,
    'BOX'::text AS match_type,
    NULL::text AS serial,
    b.sscc AS box_sscc,
    c.sscc AS carton_sscc,
    p.sscc AS pallet_sscc,
    b.id AS box_id,
    b.carton_id,
    p.id AS pallet_id
  FROM boxes b
  LEFT JOIN cartons c
    ON c.id = b.carton_id
   AND c.company_id = $4::uuid
  LEFT JOIN pallets p
    ON p.id = COALESCE(c.pallet_id, b.pallet_id)
   AND p.company_id = $4::uuid
  WHERE b.company_id = $4::uuid
    AND (
      ($2::text IS NOT NULL AND b.sscc = $2::text)
      OR b.code = $1::text
    )
),
matched_carton AS (
  SELECT
    3 AS match_priority,
    'CARTON'::text AS match_type,
    NULL::text AS serial,
    NULL::text AS box_sscc,
    c.sscc AS carton_sscc,
    p.sscc AS pallet_sscc,
    NULL::uuid AS box_id,
    c.id AS carton_id,
    p.id AS pallet_id
  FROM cartons c
  LEFT JOIN pallets p
    ON p.id = c.pallet_id
   AND p.company_id = $4::uuid
  WHERE c.company_id = $4::uuid
    AND (
      ($2::text IS NOT NULL AND c.sscc = $2::text)
      OR c.code = $1::text
    )
),
matched_pallet AS (
  SELECT
    4 AS match_priority,
    'PALLET'::text AS match_type,
    NULL::text AS serial,
    NULL::text AS box_sscc,
    NULL::text AS carton_sscc,
    p.sscc AS pallet_sscc,
    NULL::uuid AS box_id,
    NULL::uuid AS carton_id,
    p.id AS pallet_id
  FROM pallets p
  WHERE p.company_id = $4::uuid
    AND ($2::text IS NOT NULL AND p.sscc = $2::text)
),
matched AS (
  SELECT * FROM matched_unit
  UNION ALL
  SELECT * FROM matched_box
  UNION ALL
  SELECT * FROM matched_carton
  UNION ALL
  SELECT * FROM matched_pallet
  ORDER BY match_priority
  LIMIT 1
)
SELECT
  m.match_type,
  m.serial,
  m.box_sscc,
  m.carton_sscc,
  m.pallet_sscc,
  m.box_id,
  m.carton_id,
  m.pallet_id,
  CASE
    WHEN m.box_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM labels_units u
      WHERE u.company_id = $4::uuid
        AND u.box_id = m.box_id
    )
    ELSE NULL
  END AS units_in_box,
  CASE
    WHEN m.carton_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM boxes b
      WHERE b.company_id = $4::uuid
        AND b.carton_id = m.carton_id
    )
    ELSE NULL
  END AS boxes_in_carton,
  CASE
    WHEN m.pallet_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM cartons c
      WHERE c.company_id = $4::uuid
        AND c.pallet_id = m.pallet_id
    )
    ELSE NULL
  END AS cartons_in_pallet,
  CASE
    WHEN m.carton_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM labels_units u
      INNER JOIN boxes b
        ON b.id = u.box_id
       AND b.company_id = $4::uuid
      WHERE u.company_id = $4::uuid
        AND b.carton_id = m.carton_id
    )
    ELSE NULL
  END AS units_in_carton,
  CASE
    WHEN m.pallet_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM boxes b
      LEFT JOIN cartons c
        ON c.id = b.carton_id
       AND c.company_id = $4::uuid
      WHERE b.company_id = $4::uuid
        AND COALESCE(c.pallet_id, b.pallet_id) = m.pallet_id
    )
    ELSE NULL
  END AS boxes_in_pallet,
  CASE
    WHEN m.pallet_id IS NOT NULL THEN (
      SELECT COUNT(*)::int
      FROM labels_units u
      INNER JOIN boxes b
        ON b.id = u.box_id
       AND b.company_id = $4::uuid
      LEFT JOIN cartons c
        ON c.id = b.carton_id
       AND c.company_id = $4::uuid
      WHERE u.company_id = $4::uuid
        AND COALESCE(c.pallet_id, b.pallet_id) = m.pallet_id
    )
    ELSE NULL
  END AS units_in_pallet
FROM matched m;
`;

export async function GET(req: Request) {
  try {
    const { context, response } = await phase1Context(false, req);
    if (!context) return response!;
    if (!hasPermission(context, 'sku.view')) return fail("FORBIDDEN", "Your role cannot view traceability records.", 403);
    const authCompanyId = context.companyId;

    const { searchParams } = new URL(req.url);
    const code = searchParams.get("code")?.trim();
    const requestedCompanyId = searchParams.get("company_id")?.trim();

    if (!code) {
      return fail("VALIDATION_ERROR", "code required", 400);
    }

    if (requestedCompanyId && !UUID_RE.test(requestedCompanyId)) {
      return fail("VALIDATION_ERROR", "invalid company_id", 400);
    }

    if (requestedCompanyId && requestedCompanyId !== authCompanyId) {
      return fail("FORBIDDEN", "Forbidden", 403);
    }

    if (!pool) {
      return fail("INTERNAL_ERROR", "DATABASE_URL not configured", 500);
    }

    const identifiers = extractIdentifiers(code);
    const permitted = [identifiers.sscc, identifiers.serial, identifiers.raw].filter((value): value is string => Boolean(value));
    let allowed = false;
    for (const identifier of permitted) if (await canAccessTraceCode(context, identifier)) { allowed = true; break; }
    if (!allowed) return fail("FORBIDDEN", "You do not have access to this production line or code.", 403);

    const result = await pool.query<TraceabilityRow>(TRACEABILITY_QUERY, [
      identifiers.raw,
      identifiers.sscc,
      identifiers.serial,
      authCompanyId,
    ]);

    const row = result.rows[0];

    if (!row) {
      return fail("CODE_NOT_FOUND", "CODE_NOT_FOUND", 404);
    }

    const trace = buildTraceability({
        ...row,
        units_in_box: toInt(row.units_in_box),
        boxes_in_carton: toInt(row.boxes_in_carton),
        cartons_in_pallet: toInt(row.cartons_in_pallet),
        units_in_carton: toInt(row.units_in_carton),
        boxes_in_pallet: toInt(row.boxes_in_pallet),
        units_in_pallet: toInt(row.units_in_pallet),
      });
    let details: Awaited<ReturnType<typeof loadTraceDetails>> | null = null;
    try { details = await loadTraceDetails(authCompanyId, row, identifiers); }
    catch (detailError) { console.error('TRACE DETAIL ERROR:', detailError); }
    return ok(details ? { ...trace, ...details } : { ...trace, trace_details_status: 'unavailable' });
  } catch (error: any) {
    console.error("TRACEABILITY ERROR:", error);
    return fail("INTERNAL_ERROR", error?.message ?? "Internal server error", 500);
  }
}
