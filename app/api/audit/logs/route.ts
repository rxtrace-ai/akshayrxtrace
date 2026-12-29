import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { NextResponse } from "next/server";
import { canUseLine, canUsePlant, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view')) return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Your role cannot view audit history.', request_id: crypto.randomUUID() } }, { status: 403 });
  const supabase = getSupabaseAdmin();
  const { searchParams } = new URL(req.url);

  let query = supabase
    .from("audit_logs")
    .select("*")
    .eq("company_id", context.companyId)
    .order("created_at", { ascending: false });

  if (searchParams.get("action"))
    query = query.eq("action", searchParams.get("action"));

  if (searchParams.get("status"))
    query = query.eq("status", searchParams.get("status"));

  if (searchParams.get("from"))
    query = query.gte("created_at", searchParams.get("from"));

  if (searchParams.get("to"))
    query = query.lte("created_at", searchParams.get("to"));

  const { data, error } = await query.limit(5000);
  if (error) return NextResponse.json({ error: { code: 'UNAVAILABLE', message: 'Unable to load audit history.', request_id: crypto.randomUUID() } }, { status: 500 });
  if (getCurrentUserRole(context) === 'company_admin') return Response.json(data || []);
  const visible = [];
  for (const row of data || []) {
    const plantId = row.metadata?.plant_id || row.metadata?.plantId || null;
    const lineId = row.metadata?.production_line_id || row.metadata?.productionLineId || null;
    if (plantId && await canUsePlant(context, String(plantId)) && (!lineId || await canUseLine(context, String(plantId), String(lineId)))) visible.push(row);
  }
  return Response.json(visible);
}
