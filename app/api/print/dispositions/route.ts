import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('label_dispositions').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: 'Unable to load label dispositions' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const disposition = String(body?.disposition || '');
  const serial = String(body?.serial || '').trim();
  const reason = String(body?.reason || '').trim();
  if (!['reprint_requested','rejected','damaged','voided'].includes(disposition) || !serial || !reason) return NextResponse.json({ error: 'Disposition, serial and reason are required' }, { status: 400 });
  if (!await canUsePlant(context, null)) return NextResponse.json({ error: 'Production operator access required' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data: label } = await admin.from('labels_units').select('id,generation_batch_id').eq('company_id', context.companyId).eq('serial', serial).maybeSingle();
  if (!label) return NextResponse.json({ error: 'Unit serial not found in this company' }, { status: 404 });
  const { data, error } = await admin.from('label_dispositions').insert({ company_id: context.companyId, label_unit_id: label.id, generation_batch_id: label.generation_batch_id || null, disposition, reason: reason.slice(0, 500), actor_id: context.userId }).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to record label disposition' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
