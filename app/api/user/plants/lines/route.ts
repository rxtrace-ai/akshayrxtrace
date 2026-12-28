import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, hasPermission, canUseLine, normalizeEnterpriseRole } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const plantId = new URL(req.url).searchParams.get('plant_id');
  const lineId = new URL(req.url).searchParams.get('line_id');
  if (!plantId || !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const query = admin.from('plant_production_lines')
    .select('id,company_id,plant_id,name,line_code,description,is_active,packaging_capability,default_label_template,default_printer_profile_id,timezone,created_at,updated_at').eq('company_id', context.companyId).eq('plant_id', plantId)
    .order('name').limit(500);
  const { data, error } = lineId ? await query.eq('id', lineId) : await query;
  if (error) return NextResponse.json({ error: 'Unable to load production lines' }, { status: 500 });
  const items: any[] = [];
  for (const line of data || []) {
    const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
    if ((role === 'company_admin' || role === 'plant_manager') || await canUseLine(context, plantId, line.id)) items.push(line);
  }
  if (lineId && !items.length) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  const ids = items.map((line) => line.id);
  const [assignmentResult, printerResult] = ids.length ? await Promise.all([
    admin.from('seat_line_assignments').select('production_line_id,seat_id').eq('company_id', context.companyId).eq('plant_id', plantId).eq('status', 'active').in('production_line_id', ids),
    admin.from('print_printer_profiles').select('id,production_line_id,printer_name,model,is_active').eq('company_id', context.companyId).eq('plant_id', plantId).in('production_line_id', ids),
  ]) : [{ data: [], error: null } as any, { data: [], error: null } as any];
  if (assignmentResult.error || printerResult.error) return NextResponse.json({ error: 'Unable to load production-line details' }, { status: 500 });
  const assigned = new Map<string, number>();
  const printerCounts = new Map<string, number>();
  for (const row of assignmentResult.data || []) assigned.set(row.production_line_id, (assigned.get(row.production_line_id) || 0) + 1);
  for (const row of printerResult.data || []) if (row.is_active) printerCounts.set(row.production_line_id, (printerCounts.get(row.production_line_id) || 0) + 1);
  const decorated = items.map((line) => ({ ...line, assigned_user_count: assigned.get(line.id) || 0, printer_count: printerCounts.get(line.id) || 0 }));
  if (lineId) {
    const [usersResult, profilesResult] = await Promise.all([
      admin.from('seat_line_assignments').select('seat_id,created_at,seats(id,email,full_name,role,status)').eq('company_id', context.companyId).eq('plant_id', plantId).eq('production_line_id', lineId).eq('status', 'active'),
      admin.from('print_printer_profiles').select('id,printer_name,model,connection_type,is_active').eq('company_id', context.companyId).eq('plant_id', plantId).eq('production_line_id', lineId).order('printer_name'),
    ]);
    if (usersResult.error || profilesResult.error) return NextResponse.json({ error: 'Unable to load production-line details' }, { status: 500 });
    return NextResponse.json({ item: { ...decorated[0], assigned_users: usersResult.data || [], printer_profiles: profilesResult.data || [] } });
  }
  return NextResponse.json({ items: decorated });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'lines.manage')) return NextResponse.json({ error: 'Your role cannot manage production lines.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const plantId = String(body?.plant_id || '');
  const name = String(body?.name || '').trim();
  if (!plantId || !name || name.length > 120 || !await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Select a company plant and enter a line name' }, { status: 400 });
  const { data, error } = await getSupabaseAdmin().from('plant_production_lines')
    .insert({ company_id: context.companyId, plant_id: plantId, name, line_code: body?.line_code ? String(body.line_code).trim() : null, description: body?.description ? String(body.description).trim() : null, packaging_capability: Array.isArray(body?.packaging_capability) ? body.packaging_capability : [] }).select('*').single();
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'Production line already exists for this plant' : 'Unable to save production line' }, { status: error.code === '23505' ? 409 : 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'lines.manage')) return NextResponse.json({ error: 'Your role cannot manage production lines.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const id = String(body?.id || '');
  const name = body?.name === undefined ? undefined : String(body.name).trim();
  if (!id || (name !== undefined && (!name || name.length > 120))) return NextResponse.json({ error: 'Invalid production line' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: existing } = await admin.from('plant_production_lines').select('id,plant_id').eq('company_id', context.companyId).eq('id', id).maybeSingle();
  if (!existing) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  if (!await canUseLine(context, existing.plant_id, id)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  if (body?.default_printer_profile_id) {
    const { data: printer, error: printerError } = await admin.from('print_printer_profiles').select('id,plant_id,production_line_id').eq('id', String(body.default_printer_profile_id)).eq('company_id', context.companyId).maybeSingle();
    if (printerError) return NextResponse.json({ error: 'Unable to validate printer profile' }, { status: 500 });
    if (!printer || printer.plant_id !== existing.plant_id || (printer.production_line_id && printer.production_line_id !== id)) return NextResponse.json({ error: 'Printer profile must belong to the same plant and line' }, { status: 400 });
  }
  const patch = { ...(name === undefined ? {} : { name }), ...(body?.line_code === undefined ? {} : { line_code: body.line_code ? String(body.line_code).trim() : null }), ...(body?.description === undefined ? {} : { description: body.description ? String(body.description).trim() : null }), ...(Array.isArray(body?.packaging_capability) ? { packaging_capability: body.packaging_capability } : {}), ...(body?.default_label_template === undefined ? {} : { default_label_template: body.default_label_template || null }), ...(body?.default_printer_profile_id === undefined ? {} : { default_printer_profile_id: body.default_printer_profile_id || null }), ...(body?.timezone === undefined ? {} : { timezone: body.timezone || null }), ...(typeof body?.is_active === 'boolean' ? { is_active: body.is_active } : {}), updated_at: new Date().toISOString() };
  const { data, error } = await admin.from('plant_production_lines').update(patch)
    .eq('company_id', context.companyId).eq('id', id).select('*').maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to update production line' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  return NextResponse.json({ item: data });
}
