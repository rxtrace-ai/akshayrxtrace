import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context } from '@/lib/phase1/auth';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('plants').select('id,name').eq('company_id', context.companyId).eq('status','active').order('name').limit(500);
  if (error) return NextResponse.json({ error:'Unable to load company plants' }, { status:500 });
  return NextResponse.json({ items:data || [] });
}
