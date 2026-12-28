import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, hasPermission } from '@/lib/phase1/auth';

export async function PUT(req: Request, route: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return NextResponse.json({ error: 'Your role cannot manage seat assignments.' }, { status: 403 });
  const { id: seatId } = await route.params;
  const body = await req.json().catch(() => null);
  const plantIds = Array.isArray(body?.plant_ids) ? [...new Set<string>(body.plant_ids.map((value: unknown) => String(value)))].filter(Boolean) : null;
  if (!plantIds) return NextResponse.json({ error: 'plant_ids must be an array.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: seat, error: seatError } = await admin.from('seats').select('id').eq('company_id', context.companyId).eq('id', seatId).maybeSingle();
  if (seatError) return NextResponse.json({ error: 'Unable to validate seat.' }, { status: 500 });
  if (!seat) return NextResponse.json({ error: 'Seat not found in this company.' }, { status: 404 });
  if (plantIds.length) {
    const { data: plants, error } = await admin.from('plants').select('id').eq('company_id', context.companyId).eq('status', 'active').in('id', plantIds);
    if (error) return NextResponse.json({ error: 'Unable to validate plants.' }, { status: 500 });
    if ((plants || []).length !== plantIds.length) return NextResponse.json({ error: 'Every selected plant must be active and belong to this company.' }, { status: 400 });
  }
  const { data: currentLines, error: currentLinesError } = await admin.from('seat_line_assignments').select('id,plant_id').eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (currentLinesError) return NextResponse.json({ error: 'Unable to load current line assignments.' }, { status: 500 });
  const removedLineIds = (currentLines || []).filter((line) => !plantIds.includes(line.plant_id)).map((line) => line.id);
  if (removedLineIds.length) {
    const { error } = await admin.from('seat_line_assignments').update({ status: 'deactivated', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('seat_id', seatId).in('id', removedLineIds);
    if (error) return NextResponse.json({ error: 'Unable to update line assignments.' }, { status: 500 });
  }
  const { error: deactivateError } = await admin.from('seat_plant_assignments').update({ status: 'deactivated', updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('seat_id', seatId).eq('status', 'active');
  if (deactivateError) return NextResponse.json({ error: 'Unable to update plant assignments.' }, { status: 500 });
  if (plantIds.length) {
    const { error } = await admin.from('seat_plant_assignments').insert(plantIds.map((plantId: string) => ({ company_id: context.companyId, seat_id: seatId, plant_id: plantId, status: 'active' })));
    if (error) return NextResponse.json({ error: 'Unable to save plant assignments.' }, { status: error.code === '23505' ? 409 : 500 });
  }
  return NextResponse.json({ ok: true, plant_ids: plantIds });
}
