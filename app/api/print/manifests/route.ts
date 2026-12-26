import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('print_manifests').select('*').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (error) return NextResponse.json({ error: 'Unable to load print manifests' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const format = String(body?.format || '').toLowerCase();
  const itemCount = Number(body?.item_count);
  const plantId = body?.plant_id ? String(body.plant_id) : null;
  if (!['pdf','png','zpl','epl','csv'].includes(format) || !Number.isInteger(itemCount) || itemCount < 0 || itemCount > 100000) {
    return NextResponse.json({ error: 'A supported format and valid item_count are required' }, { status: 400 });
  }
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const { data, error } = await getSupabaseAdmin().from('print_manifests').insert({
    company_id: context.companyId, plant_id: plantId, generation_batch_id: body?.generation_batch_id || null,
    format, item_count: itemCount, checksum_sha256: body?.checksum_sha256 || null,
    status: 'prepared', printer_name: body?.printer_name ? String(body.printer_name).slice(0, 120) : null,
    requested_by: context.userId,
  }).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to create print manifest' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
