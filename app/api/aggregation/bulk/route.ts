import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1ScanContext, hasPermission, canUseLine } from '@/lib/phase1/auth';
import { isValidSscc } from '@/lib/offline/packline';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Level = 'unit' | 'box' | 'carton';
type Row = { index: number; parent: string; child: string; raw: string[]; status: 'accepted' | 'rejected'; reason: string };
const config = {
  unit: { parentTable: 'boxes', childTable: 'labels_units', childColumn: 'serial', parentField: 'box_id', fileParent: 'parent_box_sscc', fileChild: 'unit_serial' },
  box: { parentTable: 'cartons', childTable: 'boxes', childColumn: 'sscc', parentField: 'carton_id', fileParent: 'parent_carton_sscc', fileChild: 'box_sscc' },
  carton: { parentTable: 'pallets', childTable: 'cartons', childColumn: 'sscc', parentField: 'pallet_id', fileParent: 'parent_pallet_sscc', fileChild: 'carton_sscc' },
} as const;

function parseCsv(text: string) {
  const rows: string[][] = []; let row: string[] = []; let value = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(value.trim()); value = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) { if (char === '\r' && text[i + 1] === '\n') i++; row.push(value.trim()); if (row.some(Boolean)) rows.push(row); row = []; value = ''; }
    else value += char;
  }
  row.push(value.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}

async function validate(level: Level, input: Array<{ parent: string; child: string; raw?: string[] }>, companyId: string): Promise<Row[]> {
  const c = config[level], admin = getSupabaseAdmin();
  const rows: Row[] = input.map((item, index) => ({ index: index + 1, parent: item.parent.trim(), child: item.child.trim(), raw: item.raw || [item.parent, item.child], status: 'accepted', reason: '' }));
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.parent}\u0000${row.child}`;
    if (!row.parent) { row.status = 'rejected'; row.reason = 'Parent SSCC not found: parent is empty.'; }
    else if (!row.child) { row.status = 'rejected'; row.reason = `${level === 'unit' ? 'Unit serial' : level === 'box' ? 'Box' : 'Carton'} not found: child is empty.`; }
    else if (seen.has(key)) { row.status = 'rejected'; row.reason = 'Duplicate parent-child row in this import.'; }
    seen.add(key);
  }
  const parents = [...new Set(rows.filter((r) => r.status === 'accepted').map((r) => r.parent))];
  const children = [...new Set(rows.filter((r) => r.status === 'accepted').map((r) => r.child))];
  const loadIn = async (table: string, field: string, values: string[], columns = '*') => {
    const batches = Array.from({ length: Math.ceil(values.length / 500) }, (_, index) => values.slice(index * 500, (index + 1) * 500));
    const responses = await Promise.all(batches.map((batch) => admin.from(table).select(columns).eq('company_id', companyId).in(field, batch)));
    if (responses.some((item) => item.error)) throw new Error('Unable to validate bulk aggregation rows.');
    return responses.flatMap((item) => item.data || []);
  };
  const [parentData, childData] = await Promise.all([loadIn(c.parentTable, 'sscc', parents), loadIn(c.childTable, c.childColumn, children)]);
  const parentMap = new Map(parentData.map((item: any) => [String(item.sscc), item]));
  const childMap = new Map(childData.map((item: any) => [String(item[c.childColumn]), item]));
  const masterIds = [...new Set([...parentData, ...childData].map((item: any) => item.unit_sku_master_id).filter(Boolean))];
  const masterData = masterIds.length ? await loadIn('unit_sku_master', 'id', masterIds, 'id,sku_code,gtin,batch,expiry') : [];
  const masterMap = new Map(masterData.map((item: any) => [String(item.id), item]));
  const lotsByParent = new Map<string, Set<string>>();
  const uniqueChildren = new Set<string>();
  const capacityState = new Map<string, { used: number; capacity: number }>();
  for (const row of rows) {
    if (row.status !== 'accepted') continue;
    const p: any = parentMap.get(row.parent), child: any = childMap.get(row.child);
    if (!p) { row.status = 'rejected'; row.reason = 'Parent SSCC not found for this company.'; continue; }
    if (!child) { row.status = 'rejected'; row.reason = `${level === 'unit' ? 'Unit' : level === 'box' ? 'Box' : 'Carton'} not found for this company.`; continue; }
    if (!isValidSscc(row.parent)) { row.status = 'rejected'; row.reason = 'Parent SSCC is invalid.'; continue; }
    if (level !== 'unit' && !isValidSscc(row.child)) { row.status = 'rejected'; row.reason = `${level === 'box' ? 'Box' : 'Carton'} SSCC is invalid.`; continue; }
    const rowKey = `${row.parent}\u0000${row.child}`;
    if (uniqueChildren.has(row.child)) { row.status = 'rejected'; row.reason = 'Duplicate child identifier in this import.'; continue; }
    uniqueChildren.add(row.child);
    if (child[c.parentField]) { row.status = 'rejected'; row.reason = `${level === 'unit' ? 'Unit' : level === 'box' ? 'Box' : 'Carton'} already assigned to another active parent.`; continue; }
    if (p.unit_sku_master_id && child.unit_sku_master_id && p.unit_sku_master_id !== child.unit_sku_master_id) { row.status = 'rejected'; row.reason = 'Wrong SKU, GTIN, batch, or expiry.'; continue; }
    if (p.sku_id && child.sku_id && p.sku_id !== child.sku_id) { row.status = 'rejected'; row.reason = 'Wrong SKU.'; continue; }
    if (level === 'unit') {
      const master: any = masterMap.get(String(child.unit_sku_master_id || p.unit_sku_master_id || ''));
      if (p.unit_sku_master_id && !master) { row.status = 'rejected'; row.reason = 'SKU Master record not found.'; continue; }
      if (master && child.gtin !== master.gtin) { row.status = 'rejected'; row.reason = 'Wrong GTIN.'; continue; }
      if (master && String(child.expiry || '').slice(0, 10) !== String(master.expiry || '').slice(0, 10)) { row.status = 'rejected'; row.reason = 'Wrong expiry.'; continue; }
      if (master && String(child.batch || '') !== String(master.batch || '')) { row.status = 'rejected'; row.reason = 'Wrong batch.'; continue; }
      const lotKey = `${child.gtin || ''}|${child.batch || ''}|${child.expiry || ''}`;
      const lots = lotsByParent.get(row.parent);
      if (lots && !lots.has(lotKey)) { row.status = 'rejected'; row.reason = 'Wrong batch, GTIN, or expiry: this parent contains mixed product data.'; continue; }
      if (!lots) lotsByParent.set(row.parent, new Set([lotKey]));
    }
    const cap = Number(p.capacity ?? p.max_children ?? p.expected_child_count ?? 0);
    if (cap > 0) {
      const linkedField = level === 'unit' ? 'box_id' : level === 'box' ? 'carton_id' : 'pallet_id';
      let state = capacityState.get(row.parent);
      if (!state) {
        const { count } = await admin.from(c.childTable).select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq(linkedField, p.id);
        state = { used: count || 0, capacity: cap }; capacityState.set(row.parent, state);
      }
      if (state.used >= state.capacity) { row.status = 'rejected'; row.reason = 'Parent capacity exceeded.'; }
      else state.used++;
    }
    if (level === 'unit' && p.id) {
      let palletId = p.pallet_id || null;
      if (!palletId && p.carton_id) palletId = (await admin.from('cartons').select('pallet_id').eq('company_id', companyId).eq('id', p.carton_id).maybeSingle()).data?.pallet_id;
      if (palletId) {
        const { data: assigned } = await admin.from('shipment_pallets').select('pallet_id').eq('company_id', companyId).eq('pallet_id', palletId).is('released_at', null).limit(1);
        if (assigned?.length) { row.status = 'rejected'; row.reason = 'Shipped or received hierarchy cannot be modified.'; }
      }
    }
    if (level === 'box' && p.pallet_id) {
      const { data: assigned } = await admin.from('shipment_pallets').select('pallet_id').eq('company_id', companyId).eq('pallet_id', p.pallet_id).is('released_at', null).limit(1);
      if (assigned?.length) { row.status = 'rejected'; row.reason = 'Shipped or received hierarchy cannot be modified.'; }
    }
    if (level === 'carton') {
      const { data: assigned } = await admin.from('shipment_pallets').select('pallet_id').eq('company_id', companyId).eq('pallet_id', p.id).is('released_at', null).limit(1);
      if (assigned?.length) { row.status = 'rejected'; row.reason = 'Shipped or received hierarchy cannot be modified.'; }
    }
    void rowKey;
  }
  return rows;
}

export async function POST(req: Request) {
  const { context, response } = await phase1ScanContext(req); if (!context) return response!;
  if (!hasPermission(context, 'aggregation.perform')) return NextResponse.json({ error: 'Your role cannot perform aggregation work.' }, { status: 403 });
  const form = await req.formData().catch(() => null); if (!form) return NextResponse.json({ error: 'Upload a CSV file.' }, { status: 400 });
  const plantId = String(form.get('plant_id') || ''), lineId = String(form.get('production_line_id') || '');
  if (!plantId || !lineId || !await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'Select a plant and permitted production line for aggregation.' }, { status: 403 });
  const level = String(form.get('level') || '') as Level, commit = form.get('commit') === 'true';
  if (!(level in config)) return NextResponse.json({ error: 'Select a valid aggregation level.' }, { status: 400 });
  const file = form.get('file'); let input: Array<{ parent: string; child: string; raw: string[] }> = [];
  if (file instanceof File) {
    if (file.size > 20 * 1024 * 1024) return NextResponse.json({ error: 'CSV exceeds the 20 MB upload limit.' }, { status: 413 });
    const values = parseCsv(await file.text()); const headers = values.shift()?.map((v) => v.toLowerCase().replace(/^\ufeff/, '')) || [];
    const c = config[level], pi = headers.indexOf(c.fileParent), ci = headers.indexOf(c.fileChild);
    if (pi < 0 || ci < 0) return NextResponse.json({ error: `CSV must contain ${c.fileParent},${c.fileChild}.` }, { status: 400 });
    input = values.map((row) => ({ parent: row[pi] || '', child: row[ci] || '', raw: row }));
  } else {
    const entries = String(form.get('rows') || '');
    try { input = JSON.parse(entries); } catch { return NextResponse.json({ error: 'CSV rows are missing.' }, { status: 400 }); }
  }
  if (!input.length || input.length > 10000) return NextResponse.json({ error: 'Import must contain 1 to 10,000 rows.' }, { status: 400 });
  const result = await validate(level, input, context.companyId);
  const requestId = String(form.get('request_id') || req.headers.get('idempotency-key') || crypto.randomUUID()).slice(0, 160);
  let committed = 0; const failed: Row[] = [];
  if (commit) {
    const groups = new Map<string, Row[]>();
    for (const row of result.filter((r) => r.status === 'accepted')) groups.set(row.parent, [...(groups.get(row.parent) || []), row]);
    const operations = [...groups].flatMap(([parent, rows]) => Array.from({ length: Math.ceil(rows.length / 500) }, (_, index) => ({ parent, offset: index * 500, slice: rows.slice(index * 500, (index + 1) * 500) })));
    for (let index = 0; index < operations.length; index += 8) {
      const completed = await Promise.all(operations.slice(index, index + 8).map(async ({ parent, offset, slice }) => ({ slice, result: await getSupabaseAdmin().rpc('phase1_aggregate_with_event', { p_company_id: context.companyId, p_level: level, p_parent_code: parent, p_child_codes: slice.map((r) => r.child), p_action: 'ADD', p_reason: null, p_request_id: `${requestId}:${parent}:${offset}`.slice(0, 160), p_actor_id: context.userId, p_device_id: context.handsetId || null, p_plant_id: plantId, p_event_time: new Date().toISOString() }) })));
      for (let operationIndex = 0; operationIndex < completed.length; operationIndex++) {
        const item = completed[operationIndex];
        if (item.result.error) for (const row of item.slice) { row.status = 'rejected'; row.reason = item.result.error.message.includes('ALREADY_AGGREGATED') ? 'Child already assigned to another parent.' : item.result.error.message.includes('INCOMPATIBLE_PRODUCT') ? 'Wrong SKU, GTIN, batch, or expiry.' : 'Commit failed; retry this row.'; failed.push(row); }
        else {
          committed += item.slice.length;
          const operation = operations[index + operationIndex];
          await getSupabaseAdmin().from('traceability_events').update({ production_line_id: lineId }).eq('company_id', context.companyId).eq('event_type', 'aggregation').eq('request_id', `${requestId}:${operation.parent}:${operation.offset}`.slice(0, 160));
        }
      }
    }
  }
  return NextResponse.json({ request_id: requestId, total: result.length, validated: result.filter((r) => r.status === 'accepted').length, accepted: result.filter((r) => r.status === 'accepted').length, rejected: result.filter((r) => r.status === 'rejected').length, committed, failed: failed.length, pending: 0, rows: result });
}
