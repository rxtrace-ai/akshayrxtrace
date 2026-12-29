import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import PDFDocument from "pdfkit";
import { writeAuditLog } from "@/lib/audit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getAccessibleTraceCodes, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const supabase = getSupabaseAdmin();
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'export.reports')) return apiJson({ error: 'Your role cannot export traceability reports.' }, { status: 403 });
  const { searchParams } = new URL(req.url);

  const code = searchParams.get("code");
  const format = searchParams.get("format"); // csv | pdf

  const companyId = context.companyId;
  const actor = context.userId;
  const auditBase = {
    companyId,
    actor,
    action: "reports.trace.export",
    integrationSystem: "reports",
    metadata: { code, format },
  } as const;

  if (!code || !format) {
    try {
      await writeAuditLog({
        ...auditBase,
        status: "failed",
        metadata: { ...auditBase.metadata, error: "code and format are required" },
      });
    } catch {
      // do not fail response because auditing failed
    }
    return apiJson(
      { error: "code and format are required" },
      { status: 400 }
    );
  }

  /* =====================================================
     🔁 FULL RECURSIVE TRACE (UP + DOWN)
     ===================================================== */

  const { data, error } = await supabase.rpc(
    "full_trace_hierarchy",
    {
      p_company_id: companyId,
      p_code: code,
    }
  );

  if (error) {
    try {
      await writeAuditLog({
        ...auditBase,
        status: "failed",
        metadata: { ...auditBase.metadata, error: error.message },
      });
    } catch {
      // do not fail response because auditing failed
    }
    return apiJson(
      { error: 'Unable to create the traceability report right now.' },
      { status: 500 }
    );
  }

  let rows = data || [];
  if (getCurrentUserRole(context) !== 'company_admin') {
    const accessibleCodes = await getAccessibleTraceCodes(context);
    if (!accessibleCodes.has(code)) return apiJson({ error: 'You do not have access to this traceability record.' }, { status: 404 });
    rows = rows.filter((row: any) => accessibleCodes.has(String(row.code)) && (!row.parent_code || accessibleCodes.has(String(row.parent_code))));
  }

  /* ================= CSV EXPORT ================= */
  if (format === "csv") {
    const csv = [
      "Level,Code,Parent Level,Parent Code",
      ...rows.map(
        (r: any) =>
          `"${r.level}","${r.code}","${r.parent_level || ""}","${r.parent_code || ""}"`
      ),
    ].join("\n");

    try {
      await writeAuditLog({
        ...auditBase,
        status: "success",
        metadata: { ...auditBase.metadata, rows: rows.length },
      });
    } catch {
      // do not fail response because auditing failed
    }

    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename=trace_${code}.csv`,
      },
    });
  }

  /* ================= PDF EXPORT ================= */
  if (format === "pdf") {
    const pdfBytes = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40 });
      const chunks: Uint8Array[] = [];

      doc.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      doc.on("end", () => resolve(concatUint8Arrays(chunks)));
      doc.on("error", reject);

      doc.fontSize(16).text("RxTrace – Full Traceability Report", {
        align: "center",
      });
      doc.moveDown();

      doc.fontSize(12).text(`Search Code: ${code}`);
      doc.text(`Generated: ${new Date().toLocaleString()}`);
      doc.moveDown();

      rows.forEach((r: any) => {
        doc
          .fontSize(10)
          .text(
            `${r.level.toUpperCase()} (${r.code})` +
              (r.parent_code
                ? `  ←  ${r.parent_level.toUpperCase()} (${r.parent_code})`
                : "")
          );
      });

      doc.end();
    });

    try {
      await writeAuditLog({
        ...auditBase,
        status: "success",
        metadata: { ...auditBase.metadata, rows: rows.length },
      });
    } catch {
      // do not fail response because auditing failed
    }

    return new Response(pdfBytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename=trace_${code}.pdf`,
      },
    });
  }

  try {
    await writeAuditLog({
      ...auditBase,
      status: "failed",
      metadata: { ...auditBase.metadata, error: "Invalid format" },
    });
  } catch {
    // do not fail response because auditing failed
  }

  return apiJson(
    { error: "Invalid format" },
    { status: 400 }
  );
}

