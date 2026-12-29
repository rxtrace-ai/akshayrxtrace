import { NextResponse  } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { phase1Context, hasPermission, canUsePlant } from '@/lib/phase1/auth';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot view seat assignments.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("plants")
    .select("id, name, status")
    .eq("company_id", context.companyId)
    .eq("status", "active")
    .order("name", { ascending: true });

  if (error) {
    return apiJson({ error: 'Unable to load available plants right now.' }, { status: 500 });
  }

  const plants = [];
  for (const plant of data || []) if (await canUsePlant(context, plant.id)) plants.push(plant);
  return apiJson({ success: true, plants });
}

