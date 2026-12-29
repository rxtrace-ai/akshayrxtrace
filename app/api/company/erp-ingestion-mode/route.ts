import { apiJson } from '@/lib/api/response';
import { writeAuditLog } from '@/lib/audit';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';

const ALLOWED_MODES = new Set(['unit', 'sscc', 'both']);

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return permissionError('FORBIDDEN', 'Only a Company Admin can manage integration settings.', 403, req);

  const { data, error } = await getSupabaseAdmin()
    .from('companies')
    .select('erp_ingestion_mode')
    .eq('id', context.companyId)
    .maybeSingle();

  if (error) {
    return apiJson(
      { error: 'Failed to load ERP ingestion mode' },
      { status: 500 }
    );
  }

  return apiJson({
    ingestion_mode: data?.erp_ingestion_mode ?? null,
  });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return permissionError('FORBIDDEN', 'Only a Company Admin can manage integration settings.', 403, req);
  const admin = getSupabaseAdmin();

  const body = await req.json().catch(() => ({}));
  const requestedMode = typeof body?.ingestion_mode === 'string' ? body.ingestion_mode.trim().toLowerCase() : '';

  if (!ALLOWED_MODES.has(requestedMode)) {
    return apiJson(
      { error: 'Invalid ERP ingestion mode', code: 'invalid_ingestion_mode' },
      { status: 400 }
    );
  }

  const { data: current, error: readError } = await admin
    .from('companies')
    .select('erp_ingestion_mode')
    .eq('id', context.companyId)
    .maybeSingle();

  if (readError) {
    return apiJson(
      { error: 'Failed to load current ERP ingestion mode' },
      { status: 500 }
    );
  }

  const previousMode = current?.erp_ingestion_mode ?? null;

  const { error: updateError } = await admin
    .from('companies')
    .update({ erp_ingestion_mode: requestedMode })
    .eq('id', context.companyId);

  if (updateError) {
    return apiJson(
      { error: 'Failed to update ERP ingestion mode' },
      { status: 500 }
    );
  }

  try {
    await writeAuditLog({
      companyId: context.companyId,
      actor: context.userId,
      action: 'ERP_INGESTION_MODE_UPDATED',
      status: 'success',
      integrationSystem: 'ERP',
      metadata: {
        previous_mode: previousMode,
        next_mode: requestedMode,
      },
    });
  } catch (auditError) {
    console.error('Failed to write ERP ingestion mode audit log:', auditError);
  }

  return apiJson({
    success: true,
    ingestion_mode: requestedMode,
  });
}
