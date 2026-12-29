import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { buildSafeIlikePattern } from "@/lib/api/filter";
import { fail, ok } from "@/lib/api/response";
import { parseExpiryStrict } from "@/lib/scanner/expiry";
import { canUseLine, canUsePlant, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ScanLogRow = {
  id: string;
  scanned_at: string | null;
  raw_scan: string | null;
  parsed: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  status: string | null;
  handset_id: string | null;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toInt(value: string | null, fallback: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.floor(n);
}

function applyFilters(query: any, params: URLSearchParams) {
  const status = asString(params.get("status")).trim().toUpperCase();
  const from = asString(params.get("from")).trim();
  const to = asString(params.get("to")).trim();
  const q = asString(params.get("q")).trim();

  let next = query;
  if (status && /^[A-Z0-9_]{1,32}$/.test(status)) {
    next = next.or(`status.eq.${status},metadata->>status.eq.${status}`);
  }
  if (from) {
    next = next.gte("scanned_at", `${from}T00:00:00`);
  }
  if (to) {
    next = next.lte("scanned_at", `${to}T23:59:59`);
  }
  if (q) {
    const pattern = buildSafeIlikePattern(q, 80);
    if (pattern) {
      next = next.or(
        `raw_scan.ilike.${pattern},parsed->>serialNo.ilike.${pattern},parsed->>serial.ilike.${pattern},parsed->>serial_number.ilike.${pattern},parsed->>21.ilike.${pattern},parsed->>gtin.ilike.${pattern},parsed->>01.ilike.${pattern},parsed->>batchNo.ilike.${pattern},parsed->>batch.ilike.${pattern},parsed->>10.ilike.${pattern}`
      );
    }
  }
  return next;
}

function normalizeScanLog(row: ScanLogRow) {
  const parsedRow = row.parsed || {};
  const parsed = parsedRow.parsed && typeof parsedRow.parsed === "object"
    ? (parsedRow.parsed as Record<string, unknown>)
    : parsedRow;
  const metadata = row.metadata || {};
  const firstString = (...values: unknown[]) => values.find((value) => typeof value === "string" && value.trim()) as string | undefined;
  const serial = firstString(parsed.serialNo, parsed.serial, parsed.serial_number, parsed["21"], parsed["(21)"], (metadata as any).serial) || null;
  const gtin = firstString(parsed.gtin, parsed.gtin14, parsed["01"], parsed["(01)"], (metadata as any).gtin) || null;
  const batch = firstString(parsed.batchNo, parsed.batch, parsed.lot, parsed["10"], parsed["(10)"], (metadata as any).batch) || null;
  const rawExpiry = firstString(parsed.expiryDate, parsed.expiry, parsed.expiryYYMMDD, parsed["17"], parsed["(17)"], (metadata as any).expiry);
  const parsedExpiry = rawExpiry ? parseExpiryStrict(rawExpiry) : null;
  const expiry = parsedExpiry?.ok
    ? `${String(parsedExpiry.day).padStart(2, "0")}-${String(parsedExpiry.month).padStart(2, "0")}-${parsedExpiry.year}`
    : rawExpiry || null;
  const scannedAt = row.scanned_at && Number.isFinite(Date.parse(row.scanned_at)) ? row.scanned_at : null;
  const storedStatus = asString(row.status).toUpperCase();
  const metadataStatus = asString((metadata as any).status).toUpperCase();
  const status = (storedStatus === "SUCCESS" || storedStatus === "FAILED") && metadataStatus
    ? metadataStatus
    : storedStatus || metadataStatus || "UNKNOWN";

  return {
    id: row.id,
    scanned_at: scannedAt,
    status,
    serial_number: serial,
    gtin,
    batch,
    expiry,
    handset_id: row.handset_id || null,
  };
}

export async function GET(req: Request) {
  try {
    const admin = getSupabaseAdmin();
    const { context, response } = await phase1Context(false, req);
    if (!context) return response!;
    if (!hasPermission(context, 'audit.view')) return fail('FORBIDDEN', 'Your role cannot view scan history.', 403);

    const params = new URL(req.url).searchParams;
    const page = Math.max(1, toInt(params.get("page"), 1));
    const limit = Math.max(1, Math.min(200, toInt(params.get("limit"), 50)));
    const fromIndex = (page - 1) * limit;
    const toIndex = fromIndex + limit - 1;

    const baseQuery = admin
      .from("scan_logs")
      .select("id, scanned_at, raw_scan, parsed, metadata, status, handset_id", { count: "exact" })
      .eq("company_id", context.companyId)
      .order("scanned_at", { ascending: false });

    const filtered = applyFilters(baseQuery, params).range(fromIndex, toIndex);
    const { data, error, count } = await filtered;

    if (error) {
      return fail("INTERNAL_ERROR", "Unable to load scan history right now.", 500);
    }

    const role = getCurrentUserRole(context);
    const rows = (data || []) as ScanLogRow[];
    const visibleRows: ScanLogRow[] = [];
    for (const row of rows) {
      if (role === 'company_admin') { visibleRows.push(row); continue; }
      const meta = row.metadata || {};
      const plantId = String((meta as any).plant_id || (meta as any).plantId || '');
      const lineId = String((meta as any).production_line_id || (meta as any).productionLineId || '');
      if (!plantId || !await canUsePlant(context, plantId)) continue;
      if (role === 'line_supervisor' && !lineId) continue;
      if (lineId && !await canUseLine(context, plantId, lineId)) continue;
      visibleRows.push(row);
    }
    const items = visibleRows.map((row) => normalizeScanLog(row));
    const total = role === 'company_admin' ? Number(count || 0) : items.length;

    return ok({
      items,
      page,
      limit,
      total,
      has_more: role === 'company_admin' ? fromIndex + items.length < total : items.length === limit,
    });
  } catch (err: any) {
    return fail("INTERNAL_ERROR", err?.message || "Failed to fetch scan logs", 500);
  }
}
