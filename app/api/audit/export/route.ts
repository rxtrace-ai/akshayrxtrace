import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import PDFDocument from "pdfkit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeFilterToken } from "@/lib/api/filter";
import { canAccessTraceCode, canUseLine, canUsePlant, getAccessibleTraceCodes, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { handleReportExport } from '@/lib/phase44/export';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeCsvValue(value: unknown) {
  const normalized =
    value === null || value === undefined
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value);

  return `"${normalized.replace(/"/g, '""')}"`;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const buffer = new ArrayBuffer(total);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const supabase = getSupabaseAdmin();
  const { searchParams } = new URL(req.url);

  const type = searchParams.get("type"); // audit | trace
  if (type === 'audit') return handleReportExport(req, context, 'audit');
  if (type === 'audit' && !hasPermission(context, 'audit.view')) return apiJson({ error: 'Your role cannot export audit history.' }, { status: 403 });
  if (type === 'trace' && !hasPermission(context, 'export.reports')) return apiJson({ error: 'Your role cannot export traceability reports.' }, { status: 403 });
  const companyId = context.companyId;

  /* ======================================================
     1️⃣ AUDIT LOG EXPORT (CSV)
     ====================================================== */
  if (type === "audit") {
    let query = supabase
      .from("audit_logs")
      .select("*")
      .eq("company_id", companyId)
      .order("created_at", { ascending: false });

    if (searchParams.get("action"))
      query = query.eq("action", searchParams.get("action"));

    if (searchParams.get("status"))
      query = query.eq("status", searchParams.get("status"));

    if (searchParams.get("from"))
      query = query.gte("created_at", searchParams.get("from"));

    if (searchParams.get("to"))
      query = query.lte("created_at", searchParams.get("to"));

    const { data } = await query.limit(5000);
    let auditRows = data || [];
    if (getCurrentUserRole(context) !== 'company_admin') {
      auditRows = [];
      for (const row of data || []) {
        const plantId = row.metadata?.plant_id || row.metadata?.plantId || null;
        const lineId = row.metadata?.production_line_id || row.metadata?.productionLineId || null;
        if (plantId && await canUsePlant(context, String(plantId)) && (!lineId || await canUseLine(context, String(plantId), String(lineId)))) auditRows.push(row);
      }
    }

    const csv = [
      "Date,Actor,Action,Status,Integration,Total,Imported,Duplicates,Invalid,Skipped,Issue Count,Issue Details",
      ...auditRows.map((r) => {
        const validation = r.metadata?.validation_result || {};
        const issues = Array.isArray(r.metadata?.issue_rows) ? r.metadata.issue_rows : [];
        return [
          escapeCsvValue(r.created_at),
          escapeCsvValue(r.actor),
          escapeCsvValue(r.action),
          escapeCsvValue(r.status),
          escapeCsvValue(r.integration_system),
          escapeCsvValue(validation.total),
          escapeCsvValue(validation.imported),
          escapeCsvValue(validation.duplicates),
          escapeCsvValue(validation.invalid),
          escapeCsvValue(validation.skipped),
          escapeCsvValue(issues.length),
          escapeCsvValue(issues),
        ].join(",");
      }),
    ].join("\n");

    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": "attachment; filename=audit_logs.csv",
      },
    });
  }

  /* ======================================================
     2️⃣ TRACEABILITY EXPORT (CSV / PDF)
     ====================================================== */
  if (type === "trace") {
    const code = sanitizeFilterToken(searchParams.get("code"), 120);
    const format = searchParams.get("format"); // csv | pdf

    if (!code || !format) {
      return apiJson(
        { error: "code and format required" },
        { status: 400 }
      );
    }
    if (!await canAccessTraceCode(context, code)) return apiJson({ error: 'You do not have access to this traceability record.' }, { status: 404 });

    const [parentRowsResult, childRowsResult] = await Promise.all([
      supabase
        .from("packaging_hierarchy")
        .select("*")
        .eq("company_id", companyId)
        .eq("parent_code", code),
      supabase
        .from("packaging_hierarchy")
        .select("*")
        .eq("company_id", companyId)
        .eq("child_code", code),
    ]);

    let rows = [...(parentRowsResult.data || []), ...(childRowsResult.data || [])];
    if (getCurrentUserRole(context) !== 'company_admin') {
      const accessibleCodes = await getAccessibleTraceCodes(context);
      rows = rows.filter((row) => accessibleCodes.has(String(row.parent_code)) && accessibleCodes.has(String(row.child_code)));
    }

    /* ---------- CSV ---------- */
    if (format === "csv") {
      const csv = [
        "Parent Level,Parent Code,Child Level,Child Code,Created At",
        ...(rows || []).map(
          (r) =>
            `"${r.parent_level}","${r.parent_code}","${r.child_level}","${r.child_code}","${r.created_at}"`
        ),
      ].join("\n");

      return new Response(csv, {
        headers: {
          "Content-Type": "text/csv",
          "Content-Disposition": `attachment; filename=trace_${code}.csv`,
        },
      });
    }

    /* ---------- PDF ---------- */
    if (format === "pdf") {
      const pdfBytes = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
        const doc = new PDFDocument({ margin: 40 });
        const chunks: Uint8Array[] = [];

        doc.on("data", (chunk: Uint8Array) => chunks.push(chunk));
        doc.on("end", () => resolve(concatUint8Arrays(chunks)));
        doc.on("error", reject);

        doc.fontSize(16).text("RxTrace – Traceability Report", {
          align: "center",
        });
        doc.moveDown();
        doc.fontSize(12).text(`Searched Code: ${code}`);
        doc.text(`Generated At: ${new Date().toLocaleString()}`);
        doc.moveDown();

        rows?.forEach((r) => {
          doc
            .fontSize(10)
            .text(
              `${r.parent_level.toUpperCase()} (${r.parent_code}) → ${r.child_level.toUpperCase()} (${r.child_code})`
            );
        });

        doc.end();
      });

      return new Response(pdfBytes, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename=trace_${code}.pdf`,
        },
      });
    }

    return apiJson({ error: "Invalid format" }, { status: 400 });
  }

  return apiJson(
    { error: "Invalid export type" },
    { status: 400 }
  );
}

