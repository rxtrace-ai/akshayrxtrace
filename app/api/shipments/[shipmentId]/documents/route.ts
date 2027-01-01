import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, canUsePlant, getCurrentUserRole, hasPermission, phase1ScanContext } from '@/lib/phase1/auth';
import type { ShipmentContentSnapshot, ShipmentSkuBatch } from '@/lib/traceability/shipment-documents';

export const runtime = 'nodejs';

async function loadRows(makeQuery: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await makeQuery(offset, offset + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if ((data || []).length < 1000) return { data: rows, error: null };
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ shipmentId: string }> }) {
  const { context, response } = await phase1ScanContext(req);
  if (!context) return response!;
  if (!hasPermission(context, 'audit.view') && !hasPermission(context, 'shipment.create') && !hasPermission(context, 'shipment.receive') && !hasPermission(context, 'shipment.dispatch')) return NextResponse.json({ success: false, errors: ['Your role cannot view shipment details.'] }, { status: 403 });
  const { shipmentId } = await params;
  const admin = getSupabaseAdmin();
  const { data: shipment, error } = await admin.from('shipments').select('*,shipment_pallets(pallet_id,pallets(id,sscc))').eq('company_id', context.companyId).eq('id', shipmentId).maybeSingle();
  if (error || !shipment) return NextResponse.json({ success: false, errors: ['Shipment not found.'] }, { status: 404 });
  const role = getCurrentUserRole(context);
  if (context.handsetId && (!context.handsetPlantId || !context.handsetLineId || shipment.plant_id !== context.handsetPlantId || shipment.production_line_id !== context.handsetLineId)) return NextResponse.json({ success: false, errors: ['Shipment access denied for this handset assignment.'] }, { status: 403 });
  if (!shipment.plant_id || !await canUsePlant(context, shipment.plant_id) || (role === 'line_supervisor' && !shipment.production_line_id) || (shipment.production_line_id && !await canUseLine(context, shipment.plant_id, shipment.production_line_id))) return NextResponse.json({ success: false, errors: ['Shipment access denied.'] }, { status: 403 });
  if (shipment.content_snapshot) return NextResponse.json({ success: true, data: { shipment, snapshot: shipment.content_snapshot }, errors: [] });

  // Older shipments did not store a document snapshot. Capture their linked hierarchy once
  // so later edits or reprints use the same content that was first manifested.
  const palletIds = (shipment.shipment_pallets || []).map((link: any) => String(link.pallet_id));
  if (!palletIds.length) return NextResponse.json({ success: false, errors: ['This shipment has no linked pallets.'] }, { status: 422 });
  const [companyResult, plantResult, lineResult] = await Promise.all([
    admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle(),
    admin.from('plants').select('name,street_address,city_state').eq('company_id', context.companyId).eq('id', shipment.plant_id).maybeSingle(),
    shipment.production_line_id ? admin.from('plant_production_lines').select('name').eq('company_id', context.companyId).eq('plant_id', shipment.plant_id).eq('id', shipment.production_line_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (companyResult.error || plantResult.error || lineResult.error || !plantResult.data) return NextResponse.json({ success: false, errors: ['Unable to load shipment origin details.'] }, { status: 500 });
  const { data: pallets, error: palletError } = await admin.from('pallets').select('id,sscc').eq('company_id', context.companyId).in('id', palletIds);
  if (palletError || (pallets || []).length !== palletIds.length) return NextResponse.json({ success: false, errors: ['Unable to load the shipment pallets.'] }, { status: 500 });
  const { data: cartons, error: cartonError } = await loadRows((from, to) => admin.from('cartons').select('id,sscc,pallet_id').eq('company_id', context.companyId).in('pallet_id', palletIds).range(from, to));
  if (cartonError) return NextResponse.json({ success: false, errors: ['Unable to load shipment cartons.'] }, { status: 500 });
  const cartonIds = (cartons || []).map((item: any) => item.id);
  const { data: boxes, error: boxError } = cartonIds.length ? await loadRows((from, to) => admin.from('boxes').select('id,sscc,carton_id').eq('company_id', context.companyId).in('carton_id', cartonIds).range(from, to)) : { data: [], error: null };
  if (boxError) return NextResponse.json({ success: false, errors: ['Unable to load shipment boxes.'] }, { status: 500 });
  const boxIds = (boxes || []).map((item: any) => item.id);
  const { data: units, error: unitError } = boxIds.length ? await loadRows((from, to) => admin.from('labels_units').select('id,box_id,sku_id,gtin,batch,mfd,expiry').eq('company_id', context.companyId).in('box_id', boxIds).range(from, to)) : { data: [], error: null };
  if (unitError) return NextResponse.json({ success: false, errors: ['Unable to load shipment unit summary.'] }, { status: 500 });
  const cartonsByPallet = new Map<string, any[]>();
  const boxesByCarton = new Map<string, any[]>();
  const unitsByBox = new Map<string, any[]>();
  for (const item of cartons || []) cartonsByPallet.set(String(item.pallet_id), [...(cartonsByPallet.get(String(item.pallet_id)) || []), item]);
  for (const item of boxes || []) boxesByCarton.set(String(item.carton_id), [...(boxesByCarton.get(String(item.carton_id)) || []), item]);
  for (const item of units || []) unitsByBox.set(String(item.box_id), [...(unitsByBox.get(String(item.box_id)) || []), item]);
  const skuIds = [...new Set((units || []).map((item: any) => item.sku_id).filter(Boolean).map(String))];
  const { data: skus, error: skuError } = skuIds.length ? await admin.from('skus').select('id,sku_code,sku_name').eq('company_id', context.companyId).in('id', skuIds) : { data: [], error: null };
  if (skuError) return NextResponse.json({ success: false, errors: ['Unable to load shipment SKU details.'] }, { status: 500 });
  const skuById = new Map((skus || []).map((item: any) => [String(item.id), item]));
  const sortedPallets = [...(pallets || [])].sort((a: any, b: any) => String(a.sscc).localeCompare(String(b.sscc)));
  const snapshotPallets = sortedPallets.map((pallet: any, index: number) => {
    const palletSkuBatches = new Map<string, ShipmentSkuBatch>();
    const nestedCartons = (cartonsByPallet.get(String(pallet.id)) || []).map((carton: any) => ({
      id: String(carton.id), sscc: String(carton.sscc || ''),
      boxes: (boxesByCarton.get(String(carton.id)) || []).map((box: any) => {
        const boxUnits = unitsByBox.get(String(box.id)) || [];
        for (const unit of boxUnits) {
          const product = skuById.get(String(unit.sku_id)) as any;
          const key = [unit.sku_id || '', unit.gtin || '', unit.batch || '', unit.mfd || '', unit.expiry || ''].join('|');
          const row = palletSkuBatches.get(key) || { skuId: unit.sku_id ? String(unit.sku_id) : null, skuCode: product?.sku_code || null, skuName: product?.sku_name || null, gtin: String(unit.gtin || ''), batch: String(unit.batch || ''), mfd: unit.mfd || null, expiry: String(unit.expiry || ''), units: 0 };
          row.units += 1; palletSkuBatches.set(key, row);
        }
        return { id: String(box.id), sscc: String(box.sscc || ''), unitIds: boxUnits.map((unit: any) => String(unit.id)) };
      }),
    }));
    const nestedBoxes = nestedCartons.flatMap((carton) => carton.boxes);
    return { id: String(pallet.id), sscc: String(pallet.sscc), sequence: index + 1, cartons: nestedCartons, counts: { cartons: nestedCartons.length, boxes: nestedBoxes.length, units: nestedBoxes.reduce((sum, box) => sum + box.unitIds.length, 0) }, skuBatches: [...palletSkuBatches.values()] };
  });
  const aggregate = new Map<string, ShipmentSkuBatch>();
  for (const pallet of snapshotPallets) for (const item of pallet.skuBatches) {
    const key = [item.skuId || item.skuCode || '', item.gtin, item.batch, item.mfd || '', item.expiry].join('|');
    const current = aggregate.get(key) || { ...item, units: 0 };
    current.units += item.units; aggregate.set(key, current);
  }
  const totals = snapshotPallets.reduce((sum, pallet) => ({ cartons: sum.cartons + pallet.counts.cartons, boxes: sum.boxes + pallet.counts.boxes, units: sum.units + pallet.counts.units }), { cartons: 0, boxes: 0, units: 0 });
  const companyName = String(companyResult.data?.company_name || '');
  const snapshot: ShipmentContentSnapshot = {
    version: 1,
    shipment: { id: String(shipment.id), number: String(shipment.shipment_number), date: String(shipment.shipment_date || shipment.created_at).slice(0, 10), invoiceReference: shipment.invoice_reference || null, orderReference: shipment.order_reference || null, status: shipment.status },
    company: { id: context.companyId, name: companyName },
    sender: { name: companyName, address: `${plantResult.data.street_address}, ${plantResult.data.city_state}` },
    receiver: { name: String(shipment.destination_name), address: String(shipment.destination_address || ''), gln: shipment.destination_gln || null },
    origin: { plantId: String(shipment.plant_id), plantName: String(plantResult.data.name), lineId: String(shipment.production_line_id || ''), lineName: String(lineResult.data?.name || '') },
    counts: { pallets: snapshotPallets.length, ...totals }, skuBatches: [...aggregate.values()], pallets: snapshotPallets,
  };
  const { error: snapshotError } = await admin.from('shipments').update({ content_snapshot: snapshot }).eq('company_id', context.companyId).eq('id', shipment.id).is('content_snapshot', null);
  if (snapshotError) return NextResponse.json({ success: false, errors: ['Unable to persist the shipment document snapshot.'] }, { status: 500 });
  const { data: latest, error: latestError } = await admin.from('shipments').select('*').eq('company_id', context.companyId).eq('id', shipment.id).maybeSingle();
  if (latestError || !latest?.content_snapshot) return NextResponse.json({ success: false, errors: ['Unable to read the immutable shipment snapshot.'] }, { status: 500 });
  return NextResponse.json({ success: true, data: { shipment: latest, snapshot: latest.content_snapshot }, errors: [] });
}
