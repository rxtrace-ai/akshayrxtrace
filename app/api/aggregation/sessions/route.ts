import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('aggregation_sessions').select('*,aggregation_scan_events(*)').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: 'Unable to load aggregation sessions' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const level = String(body?.parent_level || '');
  const parentCode = String(body?.parent_code || '').trim();
  const plantId = body?.plant_id ? String(body.plant_id) : null;
  if (!['box', 'carton', 'pallet'].includes(level) || !parentCode || parentCode.length > 128) return NextResponse.json({ error: 'A valid parent level and code are required' }, { status: 400 });
  if (body?.expected_child_count != null && (!Number.isInteger(body.expected_child_count) || body.expected_child_count < 0 || body.expected_child_count > 100000)) return NextResponse.json({ error: 'expected_child_count is out of range' }, { status: 400 });
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const table = level === 'box' ? 'boxes' : level === 'carton' ? 'cartons' : 'pallets';
  const { data: parent, error: parentError } = await admin.from(table).select('id').eq('company_id', context.companyId).eq('sscc', parentCode).maybeSingle();
  if (parentError || !parent) return NextResponse.json({ error: 'Parent code not found in this company' }, { status: 404 });
  const { data, error } = await admin.from('aggregation_sessions').insert({
    company_id: context.companyId, plant_id: plantId, parent_level: level, parent_code: parentCode,
    expected_batch: body?.expected_batch ? String(body.expected_batch) : null,
    expected_child_count: Number.isInteger(body?.expected_child_count) ? body.expected_child_count : null,
    created_by: context.userId,
  }).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to create aggregation session' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
