import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, hasPermission, canUseLine, normalizeEnterpriseRole, getCurrentUserRole } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const plantId = new URL(req.url).searchParams.get('plant_id');
  const lineId = new URL(req.url).searchParams.get('line_id');
  const role = getCurrentUserRole(context);
  let allowedPlant = Boolean(plantId && await canUsePlant(context, plantId));
  if (!allowedPlant && plantId && (role === 'company_admin' || (role === 'plant_manager' && context.seatId))) {
    const adminForScope = getSupabaseAdmin();
    const [{ data: assignment }, { data: plant }] = await Promise.all([
      role === 'company_admin' ? Promise.resolve({ data: { id: 'company-admin' } }) : adminForScope.from('seat_plant_assignments').select('id')
        .eq('company_id', context.companyId).eq('seat_id', context.seatId!).eq('plant_id', plantId).eq('status', 'active').maybeSingle(),
      adminForScope.from('plants').select('id').eq('company_id', context.companyId).eq('id', plantId).maybeSingle(),
    ]);
    allowedPlant = Boolean(assignment && plant);
  }
  if (!plantId || !allowedPlant) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const query = admin.from('plant_production_lines')
    .select('id,company_id,plant_id,name,line_code,description,is_active,created_at,updated_at').eq('company_id', context.companyId).eq('plant_id', plantId)
    .order('name').limit(500);
  const { data, error } = lineId ? await query.eq('id', lineId) : await query;
  if (error) return NextResponse.json({ error: 'Unable to load production lines' }, { status: 500 });
  const items: any[] = [];
  for (const line of data || []) {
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
  if (normalizeEnterpriseRole(context.seatRole, context.isOwner) === 'line_supervisor') return NextResponse.json({ error: 'Line Supervisors can update assigned lines but cannot add new production lines.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const plantId = String(body?.plant_id || '');
  const name = String(body?.name || '').trim();
  const lineCode = String(body?.line_code || '').trim();
  const description = body?.description ? String(body.description).trim() : null;
  if (!plantId) return NextResponse.json({ error: 'Select a plant before adding a production line.' }, { status: 400 });
  if (!name || name.length > 120) return NextResponse.json({ error: 'Enter a line name with 1 to 120 characters.' }, { status: 400 });
  if (!lineCode || lineCode.length > 64) return NextResponse.json({ error: 'Enter a line code with 1 to 64 characters.' }, { status: 400 });

  const admin = getSupabaseAdmin();
  const { data: plant, error: plantError } = await admin.from('plants').select('id,status')
    .eq('id', plantId).eq('company_id', context.companyId).maybeSingle();
  if (plantError) return NextResponse.json({ error: 'Unable to verify plant access.' }, { status: 500 });
  if (!plant) return NextResponse.json({ error: 'Plant not found in your company.' }, { status: 404 });
  if (plant.status !== 'active') return NextResponse.json({ error: 'Activate this plant before adding a production line.' }, { status: 409 });
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'You do not have permission to manage production lines for this plant.' }, { status: 403 });

  const { data, error } = await admin.from('plant_production_lines')
    .insert({ company_id: context.companyId, plant_id: plantId, name, line_code: lineCode, description, is_active: body?.is_active !== false })
    .select('*').single();
  if (error) {
    return NextResponse.json(
      { error: error.code === '23505' ? 'That line code is already used at this plant.' : 'Unable to save the production line.' },
      { status: error.code === '23505' ? 409 : 500 },
    );
  }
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
  const { data: existing, error: existingError } = await admin.from('plant_production_lines').select('id,plant_id').eq('company_id', context.companyId).eq('id', id).maybeSingle();
  if (existingError) return NextResponse.json({ error: 'Unable to verify production-line access.' }, { status: 500 });
  if (!existing) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (role === 'line_supervisor' ? !await canUseLine(context, existing.plant_id, id) : !await canUsePlant(context, existing.plant_id)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  if (body?.default_printer_profile_id) {
    const { data: printer, error: printerError } = await admin.from('print_printer_profiles').select('id,plant_id,production_line_id').eq('id', String(body.default_printer_profile_id)).eq('company_id', context.companyId).maybeSingle();
    if (printerError) return NextResponse.json({ error: 'Unable to validate printer profile' }, { status: 500 });
    if (!printer || printer.plant_id !== existing.plant_id || (printer.production_line_id && printer.production_line_id !== id)) return NextResponse.json({ error: 'Printer profile must belong to the same plant and line' }, { status: 400 });
  }
  const lineCode = body?.line_code === undefined ? undefined : String(body.line_code || '').trim();
  if (name !== undefined && !name) return NextResponse.json({ error: 'Line name is required.' }, { status: 400 });
  if (lineCode !== undefined && (!lineCode || lineCode.length > 64)) return NextResponse.json({ error: 'Line code must contain 1 to 64 characters.' }, { status: 400 });
  const patch = { ...(name === undefined ? {} : { name }), ...(lineCode === undefined ? {} : { line_code: lineCode }), ...(body?.description === undefined ? {} : { description: body.description ? String(body.description).trim() : null }), ...(typeof body?.is_active === 'boolean' ? { is_active: body.is_active } : {}), updated_at: new Date().toISOString() };
  const { data, error } = await admin.from('plant_production_lines').update(patch)
    .eq('company_id', context.companyId).eq('id', id).select('*').maybeSingle();
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'That line code is already used at this plant.' : 'Unable to update production line' }, { status: error.code === '23505' ? 409 : 500 });
  if (!data) return NextResponse.json({ error: 'Production line not found' }, { status: 404 });
  return NextResponse.json({ item: data });
}
