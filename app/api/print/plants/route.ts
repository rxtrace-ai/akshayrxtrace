import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('plants').select('id,name').eq('company_id', context.companyId).eq('status','active').order('name').limit(500);
  if (error) return NextResponse.json({ error:'Unable to load company plants' }, { status:500 });
  const items: any[] = [];
  for (const plant of data || []) if (await canUsePlant(context, plant.id)) items.push(plant);
  return NextResponse.json({ items });
}
