import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, canUsePlant, canUseLine, canAccessTraceCode, hasPermission, getCurrentUserRole } from '@/lib/phase1/auth';

export const runtime = 'nodejs';

async function resolvePalletId(admin: ReturnType<typeof getSupabaseAdmin>, level: string, row: any): Promise<string | null> {
  if (level === 'pallet') return row?.id ? String(row.id) : null;
  if (row?.pallet_id) return String(row.pallet_id);
  let cartonId = row?.carton_id || null;
  if (level === 'unit' && row?.box_id) {
    const { data: box, error } = await admin.from('boxes').select('pallet_id,carton_id').eq('id', row.box_id).maybeSingle();
    if (error) throw error;
    if (box?.pallet_id) return String(box.pallet_id);
    cartonId = box?.carton_id || null;
  }
  if (cartonId) {
    const { data: carton, error } = await admin.from('cartons').select('pallet_id').eq('id', cartonId).maybeSingle();
    if (error) throw error;
    return carton?.pallet_id ? String(carton.pallet_id) : null;
  }
  return null;
}

async function isInActiveShipment(admin: ReturnType<typeof getSupabaseAdmin>, companyId: string, palletId: string | null) {
  if (!palletId) return false;
  const { data: links, error } = await admin.from('shipment_pallets').select('shipment_id').eq('company_id', companyId).eq('pallet_id', palletId).is('released_at', null);
  if (error) throw error;
  for (const link of links || []) {
    const { data: shipment, error: shipmentError } = await admin.from('shipments').select('status').eq('company_id', companyId).eq('id', link.shipment_id).maybeSingle();
    if (shipmentError) throw shipmentError;
    if (shipment && ['draft', 'dispatched'].includes(String(shipment.status))) return true;
  }
  return false;
}

export async function POST(req: Request, route: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot scan aggregation work.' }, { status: 403 });
  const { sessionId } = await route.params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const code = String(body?.code || '').trim();
  const idempotencyKey = String(body?.idempotency_key || '').trim();
  if (!code || code.length > 256 || !idempotencyKey || idempotencyKey.length > 160) return NextResponse.json({ error: 'code (max 256 chars) and idempotency_key are required' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: session, error: sessionError } = await admin.from('aggregation_sessions').select('*').eq('id', sessionId).eq('company_id', context.companyId).maybeSingle();
  if (sessionError || !session) return NextResponse.json({ error: 'Aggregation session not found' }, { status: 404 });
  if (session.status !== 'open') return NextResponse.json({ error: 'Aggregation session is closed' }, { status: 409 });
  if (!await canUsePlant(context, session.plant_id)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const role = getCurrentUserRole(context);
  if ((role === 'operator' || role === 'line_supervisor') && !session.production_line_id) return NextResponse.json({ error: 'This session has no production-line assignment. Ask a Plant Manager to review it.' }, { status: 403 });
  if (session.production_line_id && !await canUseLine(context, session.plant_id, session.production_line_id)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  if (!await canAccessTraceCode(context, session.parent_code)) return NextResponse.json({ error: 'You do not have access to this parent code.' }, { status: 403 });
  const { data: replay } = await admin.from('aggregation_scan_events').select('*').eq('company_id', context.companyId).eq('session_id', sessionId).eq('idempotency_key', idempotencyKey).maybeSingle();
  if (replay) return NextResponse.json({ item: replay, duplicate_request: true });
  if (session.status === 'paused') return NextResponse.json({ error: 'Aggregation session is paused; resume it before scanning' }, { status: 409 });
  const expectedLevel = session.parent_level === 'box' ? 'unit' : session.parent_level === 'carton' ? 'box' : 'carton';
  const table = expectedLevel === 'unit' ? 'labels_units' : expectedLevel === 'box' ? 'boxes' : 'cartons';
  const codeColumn = expectedLevel === 'unit' ? 'serial' : 'sscc';
  const childFields = expectedLevel === 'unit' ? 'id,batch,gtin,expiry,sku_id,unit_sku_master_id,box_id,generation_batch_id' : expectedLevel === 'box' ? 'id,sku_id,unit_sku_master_id,carton_id,pallet_id,generation_batch_id' : 'id,sku_id,unit_sku_master_id,pallet_id,generation_batch_id';
  const { data: child, error: childError } = await admin.from(table).select(childFields).eq('company_id', context.companyId).eq(codeColumn, code).maybeSingle();
  const childData = child as any;
  try {
    const parentTable = session.parent_level === 'box' ? 'boxes' : session.parent_level === 'carton' ? 'cartons' : 'pallets';
    const { data: parentContainer, error: parentLookupError } = await admin.from(parentTable).select('id,pallet_id,carton_id').eq('company_id', context.companyId).eq('sscc', session.parent_code).maybeSingle();
    if (parentLookupError) return NextResponse.json({ error: 'Unable to validate parent shipment protection.' }, { status: 500 });
    const parentPalletId = await resolvePalletId(admin, session.parent_level, parentContainer);
    const childPalletId = childData ? await resolvePalletId(admin, expectedLevel, childData) : null;
    if (await isInActiveShipment(admin, context.companyId, parentPalletId) || await isInActiveShipment(admin, context.companyId, childPalletId)) {
      return NextResponse.json({ error: 'This container is attached to an active shipment and cannot be changed by aggregation.' }, { status: 409 });
    }
  } catch {
    return NextResponse.json({ error: 'Unable to validate active shipment protection.' }, { status: 500 });
  }
  let scanStatus = 'accepted';
  let detail: string | null = null;
  if (body?.packaging_level && body.packaging_level !== expectedLevel) { scanStatus = 'wrong_level'; detail = 'Scanned packaging level does not match the session'; }
  else if (childError || !child) { scanStatus = 'invalid'; detail = 'Code not found for this company'; }
  else if (!await canAccessTraceCode(context, code)) return NextResponse.json({ error: 'You do not have access to this code.' }, { status: 403 });
  else if ((expectedLevel === 'unit' && childData?.box_id) || (expectedLevel === 'box' && childData?.carton_id) || (expectedLevel === 'carton' && childData?.pallet_id)) { scanStatus = 'already_aggregated'; detail = 'Scanned item is already assigned to a parent container'; }
  else if (session.expected_sku_code || session.expected_batch || childData?.unit_sku_master_id) {
    const parentTable = session.parent_level === 'box' ? 'boxes' : session.parent_level === 'carton' ? 'cartons' : 'pallets';
    const { data: parent } = await admin.from(parentTable).select('sku_id,unit_sku_master_id').eq('company_id', context.companyId).eq('sscc', session.parent_code).maybeSingle();
    const parentMasterId = (parent as any)?.unit_sku_master_id;
    const childMasterId = childData?.unit_sku_master_id;
    if (parentMasterId && childMasterId && parentMasterId !== childMasterId) {
      scanStatus = 'incompatible'; detail = 'Scanned item has a different product, GTIN, batch, or expiry from the parent';
    }
    const expectedMasterId = parentMasterId || childMasterId;
    const { data: master } = expectedMasterId
      ? await admin.from('unit_sku_master').select('sku_code,gtin,batch,expiry').eq('company_id', context.companyId).eq('id', expectedMasterId).maybeSingle()
      : { data: null };
    if (scanStatus === 'accepted' && session.expected_batch && String(master?.batch || childData?.batch || '') !== session.expected_batch) {
      scanStatus = 'wrong_batch'; detail = 'Scanned item belongs to a different batch';
    }
    if (scanStatus === 'accepted' && session.expected_sku_code && String(master?.sku_code || '').toUpperCase() !== String(session.expected_sku_code).toUpperCase()) {
      scanStatus = 'incompatible'; detail = 'Scanned item belongs to a different SKU';
    }
    if (scanStatus === 'accepted' && expectedLevel === 'unit' && master && (
      String(childData.gtin || '') !== String(master.gtin || '') || String(childData.expiry || '') !== String(master.expiry || '')
    )) {
      scanStatus = 'incompatible'; detail = 'Scanned unit GTIN or expiry does not match its approved SKU Master record';
    }
    if (scanStatus === 'accepted' && parent?.sku_id && childData?.sku_id && parent.sku_id !== childData.sku_id) {
      scanStatus = 'incompatible'; detail = 'Scanned item has a different SKU from the parent';
    }
  }
  if (scanStatus === 'accepted' && session.expected_sku_code) {
    const { data: sku, error: skuError } = childData?.sku_id
      ? await admin.from('skus').select('sku_code').eq('company_id', context.companyId).eq('id', childData.sku_id).maybeSingle()
      : { data: null, error: null };
    if (skuError || (sku && sku.sku_code.toUpperCase() !== String(session.expected_sku_code).toUpperCase())) { scanStatus = 'incompatible'; detail = 'Scanned code belongs to a different SKU'; }
  }
  if (scanStatus === 'accepted') {
    const { data: prior } = await admin.from('aggregation_scan_events').select('id').eq('company_id', context.companyId).eq('session_id', sessionId).eq('code', code).eq('scan_status', 'accepted').maybeSingle();
    if (prior) { scanStatus = 'duplicate'; detail = 'Code has already been scanned in this session'; }
  }
  if (scanStatus === 'accepted' && session.expected_child_count != null) {
    const { count, error: countError } = await admin.from('aggregation_scan_events').select('id', { count: 'exact', head: true }).eq('company_id', context.companyId).eq('session_id', sessionId).eq('scan_status', 'accepted');
    if (countError) return NextResponse.json({ error: 'Unable to validate parent container capacity.' }, { status: 500 });
    if (Number(count || 0) >= Number(session.expected_child_count)) { scanStatus = 'invalid'; detail = 'Parent container capacity is full; correct or complete the session before adding another child.'; }
  }
  const scannedLevel = ['unit', 'box', 'carton', 'pallet'].includes(String(body?.packaging_level)) ? String(body.packaging_level) : expectedLevel;
  const { data, error } = await admin.from('aggregation_scan_events').insert({
    company_id: context.companyId, session_id: sessionId, idempotency_key: idempotencyKey,
    code, packaging_level: scannedLevel, batch: body?.batch || childData?.batch || null,
    scan_status: scanStatus, detail, actor_id: context.handsetId ? null : context.userId, handset_id: context.handsetId || null,
  }).select('*').single();
  await admin.from('aggregation_sessions').update({ updated_at: new Date().toISOString() }).eq('company_id', context.companyId).eq('id', sessionId).eq('status', 'open');
  if (error?.code === '23505') {
    const { data: racedReplay } = await admin.from('aggregation_scan_events').select('*').eq('company_id', context.companyId).eq('session_id', sessionId).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (racedReplay) return NextResponse.json({ item: racedReplay, duplicate_request: true });
    if (scanStatus === 'accepted') {
      const duplicate = await admin.from('aggregation_scan_events').insert({
        company_id: context.companyId, session_id: sessionId, idempotency_key: `${idempotencyKey}:duplicate`.slice(0, 160),
        code, packaging_level: scannedLevel, batch: body?.batch || childData?.batch || null,
        scan_status: 'duplicate', detail: 'A concurrent request already recorded this code', actor_id: context.handsetId ? null : context.userId, handset_id: context.handsetId || null,
      }).select('*').single();
      if (!duplicate.error) return NextResponse.json({ item: duplicate.data }, { status: 422 });
    }
  }
  if (error) return NextResponse.json({ error: 'Unable to record scan' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: scanStatus === 'accepted' ? 201 : 422 });
}
