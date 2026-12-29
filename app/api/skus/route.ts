import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { validateUnitSkuMasterInput } from "@/lib/unitSkuMaster";
import { hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeSkuCode(value: unknown) {
  return String(value ?? "")
    .trim()
    .toUpperCase();
}

function normalizeText(value: unknown) {
  const v = String(value ?? "").trim();
  return v.length ? v : null;
}

async function requireCompanyId(permission: 'sku.view' | 'sku.manage') {
  const { context, response } = await phase1Context();
  if (!context) return { error: response! };
  if (!hasPermission(context, permission)) return { error: permissionError('FORBIDDEN', permission === 'sku.view' ? 'Your role cannot view product records.' : 'Only a Company Admin can manage product records.', 403) };
  return { companyId: context.companyId, userId: context.userId };
}

function applyNullableMatch<T extends { eq: Function; is: Function }>(
  query: T,
  column: string,
  value: string | null
) {
  return value == null ? query.is(column, null) : query.eq(column, value);
}

export async function GET(req: Request) {
  const auth = await requireCompanyId('sku.view');
  if ("error" in auth) return auth.error;

  const supabaseAdmin = getSupabaseAdmin();
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");

  if (scope === "unit_master") {
    let query = supabaseAdmin
      .from("unit_sku_master")
      .select("id, company_id, sku_code, gtin, batch, expiry, mfd, mrp, created_at, deleted_at")
      .eq("company_id", auth.companyId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });

    if (url.searchParams.get("gtin_only") === "true") {
      query = query.not("gtin", "is", null).neq("gtin", "");
    }

    const { data, error } = await query;

    if (error) {
      return apiJson({ error: 'Unable to load products right now.' }, { status: 500 });
    }

    const rows = data ?? [];
    const skuCodes = [...new Set(rows.map((row) => row.sku_code).filter(Boolean))];
    const { data: skuNames, error: skuNamesError } = skuCodes.length
      ? await supabaseAdmin.from("skus").select("sku_code, sku_name")
          .eq("company_id", auth.companyId).is("deleted_at", null).in("sku_code", skuCodes)
      : { data: [], error: null };
    if (skuNamesError) return apiJson({ error: skuNamesError.message }, { status: 400 });
    const names = new Map((skuNames ?? []).map((row) => [row.sku_code, row.sku_name]));
    return apiJson({ company_id: auth.companyId, items: rows.map((row) => ({
      ...row,
      sku_name: names.get(row.sku_code) || row.sku_code,
    })) });
  }

  const { data, error } = await supabaseAdmin
    .from("skus")
    .select("id, company_id, sku_code, sku_name, gtin, created_at, updated_at")
    .eq("company_id", auth.companyId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  if (error) {
    return apiJson({ error: 'Unable to save product details right now.' }, { status: 500 });
  }

  return apiJson({ company_id: auth.companyId, skus: data ?? [] });
}

export async function POST(req: Request) {
  const auth = await requireCompanyId('sku.manage');
  if ("error" in auth) return auth.error;

  const supabaseAdmin = getSupabaseAdmin();
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");

  const body = await req.json();

  if (scope === "unit_master") {
    const validated = await validateUnitSkuMasterInput(body);
    if (!validated.ok) {
      return apiJson({ error: validated.error }, { status: 400 });
    }

    let duplicateQuery = supabaseAdmin
      .from("unit_sku_master")
      .select("id")
      .eq("company_id", auth.companyId)
      .eq("sku_code", validated.value.sku_code)
      .eq("batch", validated.value.batch)
      .eq("expiry", validated.value.expiry)
      .is("deleted_at", null);

    duplicateQuery = applyNullableMatch(duplicateQuery, "mfd", validated.value.mfd);
    duplicateQuery = applyNullableMatch(duplicateQuery, "mrp", validated.value.mrp);

    const duplicate = await duplicateQuery.maybeSingle();

    if (duplicate.error) {
      return apiJson({ error: 'Unable to check product duplicates right now.' }, { status: 500 });
    }

    if (duplicate.data?.id) {
      return apiJson(
        {
          error:
            "Duplicate SKU Master record. A record with the same sku_code, batch, expiry, mfd, and mrp already exists. GTIN does not create a new record.",
          code: "DUPLICATE_SKU_MASTER",
        },
        { status: 409 }
      );
    }

    const { data: insertedUnitMaster, error: insertUnitMasterError } = await supabaseAdmin
      .from("unit_sku_master")
      .insert({
        company_id: auth.companyId,
        ...validated.value,
      })
      .select("id, company_id, sku_code, gtin, batch, expiry, mfd, mrp, created_at, deleted_at")
      .single();

    if (insertUnitMasterError) {
      const message =
        insertUnitMasterError.code === "23505"
          ? "Duplicate SKU Master record. A record with the same business data already exists."
          : insertUnitMasterError.message;
      return apiJson({ error: message }, { status: insertUnitMasterError.code === "23505" ? 409 : 400 });
    }

    return apiJson({ item: insertedUnitMaster });
  }

  const sku_code = normalizeSkuCode(body.sku_code);
  const sku_name = normalizeText(body.sku_name);

  if (!sku_code || !sku_name) {
    return apiJson(
      { error: "sku_code and sku_name are required" },
      { status: 400 }
    );
  }

  const { data: existing, error: existingErr } = await supabaseAdmin
    .from("skus")
    .select("id")
    .eq("company_id", auth.companyId)
    .eq("sku_code", sku_code)
    .is("deleted_at", null)
    .maybeSingle();

  if (existingErr) {
    return apiJson({ error: existingErr.message }, { status: 400 });
  }

  if (existing?.id) {
    return apiJson(
      { error: `SKU code already exists: ${sku_code}` },
      { status: 409 }
    );
  }

  const { data: inserted, error } = await supabaseAdmin
    .from("skus")
    .insert({
      company_id: auth.companyId,
      sku_code,
      sku_name,
    })
    .select("id, company_id, sku_code, sku_name, created_at, updated_at")
    .single();

  if (error) {
    return apiJson({ error: error.code === '23505' ? 'That product code is already in use.' : 'Unable to save product details right now.' }, { status: error.code === '23505' ? 409 : 500 });
  }

  return apiJson({ sku: inserted });
}

