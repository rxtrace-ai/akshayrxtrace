import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const serial = new URL(req.url).searchParams.get('serial')?.trim();
  if (!serial) return NextResponse.json({ error: 'serial is required' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: label, error } = await admin.from('labels_units').select('id,serial,payload,gtin,batch,expiry,generation_batch_id').eq('company_id', context.companyId).eq('serial', serial).maybeSingle();
  if (error) return NextResponse.json({ error: 'Unable to load label' }, { status: 500 });
  if (!label) return NextResponse.json({ error: 'Unit serial not found in this company' }, { status: 404 });
  let codeType = 'DATAMATRIX';
  if (label.generation_batch_id) {
    const { data: batch } = await admin.from('code_generation_batches').select('symbol_type').eq('company_id', context.companyId).eq('id', label.generation_batch_id).maybeSingle();
    if (batch?.symbol_type === 'QR' || batch?.symbol_type === 'DATAMATRIX') codeType = batch.symbol_type;
  }
  return NextResponse.json({ item: { ...label, code_type: codeType } });
}
