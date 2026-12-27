import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const plantId = new URL(req.url).searchParams.get('plant_id');
  if (!plantId || !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const { data, error } = await getSupabaseAdmin().from('plant_production_lines')
    .select('id,plant_id,name,is_active').eq('company_id', context.companyId).eq('plant_id', plantId)
    .eq('is_active', true).order('name').limit(500);
  if (error) return NextResponse.json({ error: 'Unable to load production lines' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(true);
  if (!context) return response!;
  const body = await req.json().catch(() => null);
  const plantId = String(body?.plant_id || '');
  const name = String(body?.name || '').trim();
  if (!plantId || !name || name.length > 120 || !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Select a company plant and enter a line name' }, { status: 400 });
  const { data, error } = await getSupabaseAdmin().from('plant_production_lines')
    .insert({ company_id: context.companyId, plant_id: plantId, name }).select('id,plant_id,name,is_active').single();
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'Production line already exists for this plant' : 'Unable to save production line' }, { status: error.code === '23505' ? 409 : 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context(true);
  if (!context) return response!;
  const body = await req.json().catch(() => null);
  const id = String(body?.id || '');
  const name = body?.name === undefined ? undefined : String(body.name).trim();
  if (!id || (name !== undefined && (!name || name.length > 120))) return NextResponse.json({ error: 'Invalid production line' }, { status: 400 });
  const patch = { ...(name === undefined ? {} : { name }), ...(typeof body?.is_active === 'boolean' ? { is_active: body.is_active } : {}), updated_at: new Date().toISOString() };
  const { data, error } = await getSupabaseAdmin().from('plant_production_lines').update(patch)
    .eq('company_id', context.companyId).eq('id', id).select('id,plant_id,name,is_active').maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to update production line' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  return NextResponse.json({ item: data });
}
