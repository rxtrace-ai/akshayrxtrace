import { NextResponse } from 'next/server';
import { canUseLine, hasPermission, phase1Context } from '@/lib/phase1/auth';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { writeAuditLog } from '@/lib/audit';

export async function POST(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return NextResponse.json({ error: 'Only a Company Admin can link a verified ERP import.' }, { status: 403 });
  const { sessionId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sessionId)) return NextResponse.json({ error: 'A valid ERP import session ID is required.' }, { status: 400 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  const plantId = typeof body?.plant_id === 'string' ? body.plant_id.trim() : '';
  const lineId = typeof body?.production_line_id === 'string' ? body.production_line_id.trim() : '';
  if (!plantId || !lineId) return NextResponse.json({ error: 'Select a plant and production line for the verified legacy import.' }, { status: 400 });
  if (!await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'You do not have access to this plant and production line.' }, { status: 403 });
  const { data, error } = await getSupabaseAdmin().rpc('phase_link_verified_legacy_erp_import', {
    p_company_id: context.companyId,
    p_session_id: sessionId,
    p_plant_id: plantId,
    p_production_line_id: lineId,
    p_actor_id: context.userId,
  });
  if (error) {
    const message = String(error.message || 'Unable to link the verified ERP import.');
    const errors: Array<[RegExp, string]> = [
      [/VERIFIED_UNIT_IMPORT_SESSION_REQUIRED/, 'The ERP session is not a completed unit import in this company.'],
      [/IMPORT_SESSION_HAS_NO_ACCEPTED_SERIAL_EVIDENCE/, 'This session does not record accepted serial identifiers.'],
      [/ACCEPTED_IMPORT_LABELS_NOT_FOUND/, 'One or more serials accepted by the ERP session are not present in this company.'],
      [/LEGACY_IMPORT_LABEL_LACKS_VERIFIABLE_METADATA|LEGACY_IMPORT_LABEL_METADATA_MISMATCH/, 'One or more accepted labels lack an exact SKU Master match and cannot be linked safely.'],
      [/ACCEPTED_IMPORT_LABEL_ALREADY_LINKED/, 'One or more accepted labels are already linked to another import or operational scope.'],
      [/INVALID_IMPORT_OPERATIONAL_SCOPE/, 'The selected plant or production line is inactive or does not belong to this company.'],
    ];
    const known = errors.find(([pattern]) => pattern.test(message));
    return NextResponse.json({ error: known?.[1] || 'Unable to link the verified ERP import.' }, { status: known ? 409 : 500 });
  }
  const result = data as { linked_count?: number; duplicate?: boolean };
  try {
    await writeAuditLog({
      companyId: context.companyId,
      actor: context.userId,
      action: 'ERP_IMPORTED_LABELS_LINKED',
      status: 'success',
      integrationSystem: 'ERP',
      metadata: { import_session_id: sessionId, plant_id: plantId, production_line_id: lineId, linked_count: result?.linked_count || 0, duplicate: Boolean(result?.duplicate) },
    });
  } catch (auditError) {
    console.error('Failed to audit verified ERP import link:', auditError);
  }
  return NextResponse.json({ success: true, ...result, session_id: sessionId });
}
