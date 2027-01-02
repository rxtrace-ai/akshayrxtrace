import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context } from '@/lib/phase1/auth';

export async function POST(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return NextResponse.json({ error: 'Only a Company Admin can archive or restore ERP imports.' }, { status: 403 });

  const { sessionId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sessionId)) return NextResponse.json({ error: 'A valid ERP import session ID is required.' }, { status: 400 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  const action = body?.action === 'archive' || body?.action === 'restore' ? body.action : null;
  if (!action) return NextResponse.json({ error: 'Choose archive or restore.' }, { status: 400 });

  const { data, error } = await getSupabaseAdmin().rpc('phase_set_erp_import_archive_state', {
    p_company_id: context.companyId,
    p_session_id: sessionId,
    p_action: action,
    p_actor_id: context.userId,
  });
  if (error) {
    const message = String(error.message || 'Unable to update ERP import history.');
    const rules: Array<[RegExp, string]> = [
      [/COMPLETED_UNIT_IMPORT_REQUIRED/, 'The completed unit import was not found in this company.'],
      [/IMPORT_NOT_ARCHIVED/, 'This import is already active.'],
      [/IMPORT_ALREADY_ARCHIVED/, 'This import is already archived.'],
      [/IMPORT_HAS_NO_ACCEPTED_LABELS/, 'This import has no accepted saved labels.'],
      [/IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS/, 'Every accepted unit must be assigned to a shipment before archiving.'],
    ];
    const known = rules.find(([pattern]) => pattern.test(message));
    return NextResponse.json({ error: known?.[1] || 'Unable to update ERP import history.' }, { status: known ? 409 : 500 });
  }

  return NextResponse.json({ success: true, ...data });
}
