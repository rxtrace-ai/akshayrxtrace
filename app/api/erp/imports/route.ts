import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, getCurrentUserRole, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { indexShipmentUnitSnapshots, shipmentEvidenceForUnit } from '@/lib/erp/shipmentSnapshot';

type UnitRow = {
  id: string;
  serial: string;
  gtin: string;
  batch: string;
  plant_id: string | null;
  production_line_id: string | null;
  generation_batch_id: string | null;
  import_session_id: string | null;
  unit_sku_master_id: string | null;
  box_id: string | null;
};

function acceptedSerials(session: any): string[] {
  const rows = Array.isArray(session?.result_json?.row_results) ? session.result_json.row_results : [];
  const serials: string[] = rows.filter((row: any) => String(row?.status).toLowerCase() === 'accepted')
    .map((row: any) => String(row?.serial || '').trim()).filter(Boolean);
  return [...new Set<string>(serials)];
}

async function loadRows(queryFactory: (from: number, to: number) => any) {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await queryFactory(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.import') && !hasPermission(context, 'audit.view') && !hasPermission(context, 'print.execute')) {
    return NextResponse.json({ error: 'Your role cannot view ERP import history.' }, { status: 403 });
  }

  const includeArchived = new URL(req.url).searchParams.get('archived') === 'true';
  const offset = Math.max(0, Math.min(1000000, Number(new URL(req.url).searchParams.get('offset')) || 0));
  const admin = getSupabaseAdmin();
  const role = getCurrentUserRole(context);
  const { data: sessions, error: sessionError } = await admin.from('erp_import_sessions')
    .select('id,import_type,status,created_at,updated_at,imported_rows,duplicate_rows,invalid_rows,result_json,archived_at,archived_by,restored_at,restored_by')
    .eq('company_id', context.companyId).eq('import_type', 'unit').eq('status', 'completed')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 199);
  if (sessionError) return NextResponse.json({ error: 'Unable to load ERP import history.' }, { status: 500 });
  const selectedSessions = (sessions || []).filter((session: any) => includeArchived ? Boolean(session.archived_at) : !session.archived_at);
  const pagination = { has_more: (sessions || []).length === 200, next_offset: offset + (sessions || []).length };
  if (!selectedSessions.length) return NextResponse.json({ items: [], ...pagination, can_manage: hasPermission(context, 'regulatory.manage'), can_print: hasPermission(context, 'print.execute') });

  try {
    const sessionUnits = new Map<string, UnitRow[]>();
    const legacySerials = new Map<string, string[]>();
    const allUnits = new Map<string, UnitRow>();

    for (const session of selectedSessions) {
      const direct = await loadRows((from, to) => admin.from('labels_units')
        .select('id,serial,gtin,batch,plant_id,production_line_id,generation_batch_id,import_session_id,unit_sku_master_id,box_id')
        .eq('company_id', context.companyId).eq('import_session_id', session.id).order('id').range(from, to));
      for (const unit of direct) allUnits.set(String(unit.id), unit as UnitRow);
      sessionUnits.set(String(session.id), direct as UnitRow[]);

      const evidence = acceptedSerials(session);
      legacySerials.set(String(session.id), evidence);
      const missingEvidence = evidence.filter((serial) => !direct.some((unit: any) => String(unit.serial) === serial));
      for (let start = 0; start < missingEvidence.length; start += 500) {
        const serialChunk = missingEvidence.slice(start, start + 500);
        const labels = await loadRows((from, to) => admin.from('labels_units')
          .select('id,serial,gtin,batch,plant_id,production_line_id,generation_batch_id,import_session_id,unit_sku_master_id,box_id')
          .eq('company_id', context.companyId).in('serial', serialChunk).order('id').range(from, to));
        for (const unit of labels) {
          if (evidence.includes(String(unit.serial))) allUnits.set(String(unit.id), unit as UnitRow);
          sessionUnits.set(String(session.id), [...(sessionUnits.get(String(session.id)) || []), unit as UnitRow]);
        }
      }
    }

    const units = [...allUnits.values()];
    const masterIds = [...new Set(units.map((unit) => unit.unit_sku_master_id).filter(Boolean))] as string[];
    const batchIds = [...new Set(units.map((unit) => unit.generation_batch_id).filter(Boolean))] as string[];
    const [mastersResult, batchesResult, plantsResult, linesResult, manifestsResult, batchManifestsResult] = await Promise.all([
      masterIds.length ? admin.from('unit_sku_master').select('id,sku_code').eq('company_id', context.companyId).in('id', masterIds) : Promise.resolve({ data: [], error: null }),
      batchIds.length ? admin.from('code_generation_batches').select('id,plant_id,production_line_id,sku_code_snapshot,product_batch_snapshot').eq('company_id', context.companyId).in('id', batchIds) : Promise.resolve({ data: [], error: null }),
      admin.from('plants').select('id,name').eq('company_id', context.companyId),
      admin.from('plant_production_lines').select('id,plant_id,name').eq('company_id', context.companyId),
      admin.from('print_manifests').select('id,import_session_id,status,created_at,item_count').eq('company_id', context.companyId).in('import_session_id', selectedSessions.map((session: any) => session.id)).order('created_at', { ascending: false }),
      batchIds.length ? admin.from('print_manifests').select('id,import_session_id,generation_batch_id,generation_batch_ids,status,created_at,item_count').eq('company_id', context.companyId).in('generation_batch_id', batchIds).order('created_at', { ascending: false }) : Promise.resolve({ data: [], error: null }),
    ]);
    if (mastersResult.error || batchesResult.error || plantsResult.error || linesResult.error || manifestsResult.error || batchManifestsResult.error) {
      return NextResponse.json({ error: 'Unable to load ERP import details.' }, { status: 500 });
    }
    const masters = new Map((mastersResult.data || []).map((row: any) => [String(row.id), row]));
    const batches = new Map((batchesResult.data || []).map((row: any) => [String(row.id), row]));
    const plants = new Map((plantsResult.data || []).map((row: any) => [String(row.id), row.name]));
    const lines = new Map((linesResult.data || []).map((row: any) => [String(row.id), row.name]));

    const shipments = await loadRows((from, to) => admin.from('shipments')
      .select('id,status,content_snapshot').eq('company_id', context.companyId).range(from, to));
    const shipmentUnits = indexShipmentUnitSnapshots(shipments.map((shipment: any) => ({
      id: String(shipment.id), status: String(shipment.status), content_snapshot: shipment.content_snapshot,
    })));

    const items: any[] = [];
    for (const session of selectedSessions) {
      const sessionId = String(session.id);
      const sessionRows = sessionUnits.get(sessionId) || [];
      const evidence = legacySerials.get(sessionId) || [];
      const acceptedCount = sessionRows.length || evidence.length || Number(session.imported_rows || 0);
      const skuValues = [...new Set(sessionRows.map((unit) => {
        const generation = unit.generation_batch_id ? batches.get(String(unit.generation_batch_id)) : null;
        return generation?.sku_code_snapshot || (unit.unit_sku_master_id ? masters.get(String(unit.unit_sku_master_id))?.sku_code : null);
      }).filter(Boolean))];
      const batchValues = [...new Set(sessionRows.map((unit) => unit.batch).filter(Boolean))];
      const scopes = [...new Map(sessionRows.filter((unit) => unit.plant_id && unit.production_line_id)
        .map((unit) => [`${unit.plant_id}:${unit.production_line_id}`, { plant_id: String(unit.plant_id), production_line_id: String(unit.production_line_id) }])).values()];
      const allScopedRowsAllowed = role === 'company_admin' || (sessionRows.length > 0 && scopes.length > 0 &&
        scopes.length === new Set(sessionRows.map((unit) => `${unit.plant_id || ''}:${unit.production_line_id || ''}`)).size &&
        (await Promise.all(scopes.map((scope) => canUseLine(context, scope.plant_id, scope.production_line_id)))).every(Boolean));
      if (!allScopedRowsAllowed) continue;

      const evidenceByUnit = sessionRows.map((unit) => shipmentEvidenceForUnit(shipmentUnits, String(unit.id)));
      const shippedUnits = evidenceByUnit.filter((evidence) => evidence.length > 0).length;
      const relatedStatuses = [...new Set(evidenceByUnit.flatMap((evidence) => evidence.map((item) => item.status)))];
      const labelStatus = sessionRows.length ? `${sessionRows.length} accepted label${sessionRows.length === 1 ? '' : 's'}` : evidence.length ? 'Verified legacy serials' : 'No accepted labels found';
      const sessionBatchIds = new Set(sessionRows.map((unit) => String(unit.generation_batch_id)).filter(Boolean));
      const manifest = [...(manifestsResult.data || []), ...(batchManifestsResult.data || [])]
        .filter((row: any) => String(row.import_session_id || '') === sessionId || sessionBatchIds.has(String(row.generation_batch_id || '')) || (row.generation_batch_ids || []).some((id: string) => sessionBatchIds.has(String(id))))
        .sort((left: any, right: any) => String(right.created_at).localeCompare(String(left.created_at)))[0];
      const allLinked = sessionRows.length > 0 && sessionRows.every((unit) => unit.import_session_id === sessionId);
      const linkableLegacy = role === 'company_admin' && evidence.length > 0 && sessionRows.length === evidence.length && sessionRows.every((unit) => !unit.import_session_id && !unit.generation_batch_id);
      items.push({
        id: sessionId,
        created_at: session.created_at,
        sku: skuValues.length ? skuValues.join(', ') : '—',
        batch: batchValues.length ? batchValues.join(', ') : '—',
        plant_line: scopes.map((scope) => `${plants.get(scope.plant_id) || 'Plant'} / ${lines.get(scope.production_line_id) || 'Line'}`).join(', ') || 'Not linked',
        plant_id: scopes.length === 1 ? scopes[0].plant_id : null,
        production_line_id: scopes.length === 1 ? scopes[0].production_line_id : null,
        accepted_quantity: acceptedCount,
        accepted_serials: sessionRows.map((unit) => unit.serial),
        duplicate_count: Number(session.duplicate_rows || 0),
        rejected_count: Number(session.invalid_rows || 0),
        label_status: labelStatus,
        print_status: manifest?.status || 'Not printed',
        shipment_status: acceptedCount > 0 && shippedUnits === acceptedCount
          ? `All assigned · ${relatedStatuses.join(', ') || 'Shipment created'}`
          : shippedUnits > 0 ? `${shippedUnits}/${acceptedCount} assigned` : 'Not assigned',
        shipment_assigned_count: shippedUnits,
        linkable_legacy: linkableLegacy,
        linked: allLinked,
        generation_batch_ids: [...new Set(sessionRows.map((unit) => unit.generation_batch_id).filter(Boolean))],
        archived_at: session.archived_at,
        archived_by: session.archived_by,
        restored_at: session.restored_at,
        restored_by: session.restored_by,
        can_archive: role === 'company_admin' && acceptedCount > 0 && shippedUnits === acceptedCount && !session.archived_at,
        can_restore: role === 'company_admin' && Boolean(session.archived_at),
      });
    }
    return NextResponse.json({ items, ...pagination, can_manage: hasPermission(context, 'regulatory.manage'), can_print: hasPermission(context, 'print.execute') });
  } catch {
    return NextResponse.json({ error: 'Unable to load ERP import history.' }, { status: 500 });
  }
}
