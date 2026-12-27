import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const url = new URL(req.url);
  const serial = url.searchParams.get('serial')?.trim();
  const generationBatchId = url.searchParams.get('generation_batch_id')?.trim();
  const level = url.searchParams.get('level') || 'unit';
  if (generationBatchId) {
    if (!['unit', 'box', 'carton', 'pallet'].includes(level)) return NextResponse.json({ error: 'Invalid packaging level' }, { status: 400 });
    const table = level === 'unit' ? 'labels_units' : level === 'box' ? 'boxes' : `${level}s`;
    const columns = level === 'unit' ? 'id,serial,payload,gtin,batch,expiry,generation_batch_id' : 'id,sscc,sscc_with_ai,generation_batch_id';
    const items: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await getSupabaseAdmin().from(table).select(columns).eq('company_id', context.companyId).eq('generation_batch_id', generationBatchId).order('id').range(from, from + 999);
      if (error) return NextResponse.json({ error: 'Unable to load company print batch' }, { status: 500 });
      items.push(...(data || []));
      if (!data || data.length < 1000) break;
      if (items.length > 100000) return NextResponse.json({ error: 'Print batch exceeds 100000 labels' }, { status: 413 });
    }
    if (!items.length) return NextResponse.json({ error: 'No labels found for this batch and packaging level' }, { status: 404 });
    let codeType = 'DATAMATRIX';
    if (level === 'unit') {
      const { data: batch } = await getSupabaseAdmin().from('code_generation_batches').select('symbol_type').eq('company_id', context.companyId).eq('id', generationBatchId).maybeSingle();
      if (batch?.symbol_type === 'QR' || batch?.symbol_type === 'DATAMATRIX') codeType = batch.symbol_type;
      return NextResponse.json({ items: items.map((item) => ({ ...item, code_type: codeType, packaging_level: level })) });
    }
    return NextResponse.json({ items: items.map((item) => ({ ...item, serial: item.sscc, payload: item.sscc_with_ai || `(00)${item.sscc}`, gtin: null, batch: null, code_type: 'DATAMATRIX', packaging_level: level })) });
  }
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
