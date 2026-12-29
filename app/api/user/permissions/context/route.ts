import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';

const permissions = ['sku.view','sku.manage','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','shipment.dispatch','shipment.receive','print.execute','print.manage','plants.manage','lines.manage','seats.manage','audit.view','export.epcis','export.reports','regulatory.manage','regulatory.import','regulatory.export','print.review','company.manage'] as const;

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  const admin = getSupabaseAdmin();
  const [{ data: company, error: companyError }, { data: companyPlants, error: plantsError }] = await Promise.all([
    admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle(),
    admin.from('plants').select('id,name,plant_code,status').eq('company_id', context.companyId).eq('status', 'active').order('name'),
  ]);
  if (companyError || plantsError) return NextResponse.json({ error: { code: 'UNAVAILABLE', message: 'Unable to load your work area.', request_id: crypto.randomUUID() } }, { status: 500 });
  const plants = [];
  const lines = [];
  for (const plant of companyPlants || []) {
    if (!await canUsePlant(context, plant.id)) continue;
    plants.push(plant);
    const { data: plantLines, error } = await admin.from('plant_production_lines').select('id,plant_id,name,line_code,is_active').eq('company_id', context.companyId).eq('plant_id', plant.id).eq('is_active', true).order('name');
    if (error) return NextResponse.json({ error: { code: 'UNAVAILABLE', message: 'Unable to load your production lines.', request_id: crypto.randomUUID() } }, { status: 500 });
    for (const line of plantLines || []) if (await canUseLine(context, plant.id, line.id)) lines.push(line);
  }
  return NextResponse.json({
    company: { id: context.companyId, name: company?.company_name || 'Company' },
    role: getCurrentUserRole(context),
    permissions: permissions.filter((permission) => hasPermission(context, permission)),
    plants,
    lines,
  });
}
