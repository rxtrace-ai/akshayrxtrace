import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1ScanContext } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!context.handsetId) return NextResponse.json({ error: 'Handset authentication is required.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const [companyResult, plantResult, lineResult] = await Promise.all([
    admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle(),
    context.handsetPlantId ? admin.from('plants').select('name').eq('company_id', context.companyId).eq('id', context.handsetPlantId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    context.handsetPlantId && context.handsetLineId ? admin.from('plant_production_lines').select('name').eq('company_id', context.companyId).eq('plant_id', context.handsetPlantId).eq('id', context.handsetLineId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (companyResult.error || plantResult.error || lineResult.error) return NextResponse.json({ error: 'Unable to load handset assignment.' }, { status: 500 });
  return NextResponse.json({
    success: true,
    handset_id: context.handsetId,
    company: { id: context.companyId, name: companyResult.data?.company_name || 'RxTrace Company' },
    plant: context.handsetPlantId ? { id: context.handsetPlantId, name: plantResult.data?.name || 'Assigned plant' } : null,
    line: context.handsetLineId ? { id: context.handsetLineId, name: lineResult.data?.name || 'Assigned line' } : null,
    permissions: { aggregation: true, shipment_receive: hasPermission(context, 'shipment.receive'), shipment_dispatch: hasPermission(context, 'shipment.dispatch') },
    status: 'ACTIVE',
  });
}
