import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant, canUseLine, canAccessTraceCode, hasPermission, normalizeEnterpriseRole, getCurrentUserRole } from '@/lib/phase1/auth';
import { validatePlantLineOwnership } from '@/lib/phase1/operationalContext';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  const handset = Boolean(context.handsetId);
  if (handset && !hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'This handset cannot view aggregation sessions.' }, { status: 403 });
  if (!handset && !hasPermission(context, 'sku.view')) return NextResponse.json({ error: 'Your role cannot view aggregation history.' }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const requestedPlantId = params.get('plant_id');
  const requestedLineId = params.get('production_line_id');
  if (handset && (!context.handsetPlantId || !context.handsetLineId)) return NextResponse.json({ error: 'Assign this handset to a plant and production line to view aggregation sessions.' }, { status: 403 });
  if (handset && ((requestedPlantId && requestedPlantId !== context.handsetPlantId) || (requestedLineId && requestedLineId !== context.handsetLineId))) return NextResponse.json({ error: 'This device is assigned to a different production line.' }, { status: 403 });
  const selectedPlantId = handset ? context.handsetPlantId : requestedPlantId;
  const selectedLineId = handset ? context.handsetLineId : requestedLineId;
  if (selectedPlantId && !await canUsePlant(context, selectedPlantId)) return NextResponse.json({ error: 'You do not have access to this plant.' }, { status: 403 });
  if (selectedLineId && (!selectedPlantId || !await canUseLine(context, selectedPlantId, selectedLineId))) return NextResponse.json({ error: 'You do not have access to this production line.' }, { status: 403 });
  let sessionQuery = getSupabaseAdmin().from('aggregation_sessions').select('*,aggregation_scan_events(*)').eq('company_id', context.companyId).order('created_at', { ascending: false }).limit(100);
  if (selectedPlantId) sessionQuery = sessionQuery.eq('plant_id', selectedPlantId);
  if (selectedLineId) sessionQuery = sessionQuery.eq('production_line_id', selectedLineId);
  const { data, error } = await sessionQuery;
  if (error) return NextResponse.json({ error: 'Unable to load aggregation sessions' }, { status: 500 });
  const role = getCurrentUserRole(context);
  const visibleSessions: any[] = [];
  for (const item of data || []) if ((role !== 'operator' && role !== 'line_supervisor' || Boolean(item.production_line_id)) && await canUsePlant(context, item.plant_id) && (!item.production_line_id || await canUseLine(context, item.plant_id, item.production_line_id))) visibleSessions.push(item);
  let importQuery = getSupabaseAdmin().from('traceability_events').select('id,event_time,request_id,payload,production_line_id').eq('company_id', context.companyId).eq('event_type', 'aggregation').order('event_time', { ascending: false }).limit(100);
  if (selectedPlantId) importQuery = importQuery.eq('plant_id', selectedPlantId);
  if (selectedLineId) importQuery = importQuery.eq('production_line_id', selectedLineId);
  const { data: imports, error: importsError } = await importQuery;
  if (importsError) return NextResponse.json({ error: 'Unable to load aggregation history' }, { status: 500 });
  const visibleImports: any[] = [];
  for (const item of imports || []) {
    const plantId = item.payload?.plant_id || item.payload?.plantId || null;
    const lineId = item.production_line_id || item.payload?.production_line_id || null;
    if ((role !== 'operator' && role !== 'line_supervisor' || Boolean(lineId)) && (plantId
      ? await canUsePlant(context, String(plantId)) && (!lineId || await canUseLine(context, String(plantId), String(lineId)))
      : ['company_admin','auditor'].includes(String(normalizeEnterpriseRole(context.seatRole, context.isOwner))))) visibleImports.push(item);
  }
  return NextResponse.json({ items: visibleSessions, imports: visibleImports });
}

export async function POST(req: Request) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot start aggregation work.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const level = String(body?.parent_level || '');
  const parentCode = String(body?.parent_code || '').trim();
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const requestedPlantId = body?.plant_id ? String(body.plant_id) : null;
  const requestedLineId = body?.production_line_id ? String(body.production_line_id) : null;
  if (context.handsetId && ((requestedPlantId && requestedPlantId !== context.handsetPlantId) || (requestedLineId && requestedLineId !== context.handsetLineId))) return NextResponse.json({ error: 'This device is assigned to a different production line.' }, { status: 403 });
  const plantId = context.handsetId ? context.handsetPlantId || null : requestedPlantId;
  const productionLineId = context.handsetId ? context.handsetLineId || null : requestedLineId;
  const expectedSkuCode = body?.expected_sku_code ? String(body.expected_sku_code).trim().toUpperCase() : null;
  if (!['box', 'carton', 'pallet'].includes(level) || !parentCode || parentCode.length > 128 || !requestId || requestId.length > 160) return NextResponse.json({ error: 'A valid parent level, code, and request ID are required' }, { status: 400 });
  if (!plantId || !productionLineId) return NextResponse.json({ error: 'Select a plant and production line for aggregation.' }, { status: 400 });
  if (body?.expected_child_count != null && (!Number.isInteger(body.expected_child_count) || body.expected_child_count < 0 || body.expected_child_count > 100000)) return NextResponse.json({ error: 'expected_child_count is out of range' }, { status: 400 });
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  if (productionLineId && !await canUseLine(context, plantId, productionLineId)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  const ownership = await validatePlantLineOwnership(context.companyId, plantId, productionLineId);
  if (ownership.unavailable) return NextResponse.json({ error: 'Unable to verify the selected production line.' }, { status: 500 });
  if (!ownership.ok) return NextResponse.json({ error: 'This production line does not belong to the selected plant.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: replay, error: replayError } = await admin.from('aggregation_sessions').select('*').eq('company_id', context.companyId).eq('offline_session_id', requestId).maybeSingle();
  if (replayError) return NextResponse.json({ error: 'Unable to check session request' }, { status: 500 });
  if (replay) {
    if (replay.created_by !== context.userId) return NextResponse.json({ error: 'Request ID belongs to another user or handset.' }, { status: 403 });
    if (replay.parent_level !== level || replay.parent_code !== parentCode || (replay.expected_batch || null) !== (body?.expected_batch ? String(body.expected_batch) : null) || (replay.expected_sku_code || null) !== expectedSkuCode || (replay.expected_child_count ?? null) !== (Number.isInteger(body?.expected_child_count) ? body.expected_child_count : null) || (replay.plant_id || null) !== plantId || (replay.production_line_id || null) !== productionLineId) return NextResponse.json({ error: 'Request ID was reused with different session details' }, { status: 409 });
    return NextResponse.json({ item: replay, duplicate: true });
  }
  const table = level === 'box' ? 'boxes' : level === 'carton' ? 'cartons' : 'pallets';
  const { data: parent, error: parentError } = await admin.from(table).select('id').eq('company_id', context.companyId).eq('sscc', parentCode).maybeSingle();
  if (parentError || !parent) return NextResponse.json({ error: 'Parent code not found in this company' }, { status: 404 });
  if (!await canAccessTraceCode(context, parentCode)) return NextResponse.json({ error: 'You do not have access to this parent code.' }, { status: 403 });
  const { data, error } = await admin.from('aggregation_sessions').insert({
    company_id: context.companyId, plant_id: plantId, production_line_id: productionLineId, parent_level: level, parent_code: parentCode,
    expected_sku_code: expectedSkuCode,
    offline_session_id: requestId,
    expected_batch: body?.expected_batch ? String(body.expected_batch) : null,
    expected_child_count: Number.isInteger(body?.expected_child_count) ? body.expected_child_count : null,
    created_by: context.userId,
  }).select('*').single();
  if (error?.code === '23505') {
    const { data: racedReplay } = await admin.from('aggregation_sessions').select('*').eq('company_id', context.companyId).eq('offline_session_id', requestId).maybeSingle();
    if (racedReplay && racedReplay.created_by !== context.userId) return NextResponse.json({ error: 'Request ID belongs to another user or handset.' }, { status: 403 });
    if (racedReplay) return NextResponse.json({ item: racedReplay, duplicate: true });
  }
  if (error) return NextResponse.json({ error: 'Unable to create aggregation session' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}
