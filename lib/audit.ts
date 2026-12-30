import { getSupabaseAdmin } from '@/lib/supabase/admin';

type AuditContext = {
  companyId: string;
  userId: string;
  isOwner: boolean;
  seatRole: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
};

type AuditEventInput = {
  context: AuditContext;
  action: string;
  result: 'success' | 'failed';
  resourceType?: string;
  resourceId?: string | null;
  plantId?: string | null;
  productionLineId?: string | null;
  request?: Request;
  requestId?: string | null;
  previousState?: Record<string, unknown> | null;
  newState?: Record<string, unknown> | null;
  errorReason?: string | null;
  integrationSystem?: string | null;
  metadata?: Record<string, unknown>;
};

function safeUuid(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized) ? normalized : null;
}

function safeRequestId(request?: Request, explicit?: string | null): string {
  const supplied = explicit || request?.headers.get('x-request-id') || request?.headers.get('idempotency-key');
  const value = supplied?.trim() || '';
  return value && value.length <= 128 && /^[a-zA-Z0-9._:/-]+$/.test(value) ? value : crypto.randomUUID();
}

function requestDeviceMetadata(request?: Request): Record<string, string> {
  if (!request) return {};
  const metadata: Record<string, string> = {};
  const userAgent = request.headers.get('user-agent')?.slice(0, 256);
  const deviceId = request.headers.get('x-device-id')?.trim().slice(0, 128);
  const candidateIp = (request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '').split(',')[0]?.trim();
  if (userAgent) metadata.user_agent = userAgent;
  if (deviceId && /^[a-zA-Z0-9._:-]+$/.test(deviceId)) metadata.device_id = deviceId;
  if (candidateIp && /^(?:\d{1,3}\.){3}\d{1,3}$|^[a-fA-F0-9:]+$/.test(candidateIp)) metadata.ip_address = candidateIp;
  return metadata;
}

function roleFor(context: AuditContext): string {
  return context.isOwner ? 'company_admin' : String(context.seatRole || 'unknown').toLowerCase();
}

export async function writeAuditEvent(input: AuditEventInput): Promise<string> {
  const requestId = safeRequestId(input.request, input.requestId);
  const companyId = safeUuid(input.context.companyId);
  const actorUserId = safeUuid(input.context.userId);
  if (!companyId || !actorUserId) throw new Error('Audit event could not be recorded.');

  const resourceId = typeof input.resourceId === 'string' ? input.resourceId.slice(0, 256) : null;
  const actorRole = roleFor(input.context);
  const actorName = typeof input.context.actorName === 'string' ? input.context.actorName.trim() || null : null;
  const actorEmail = typeof input.context.actorEmail === 'string' ? input.context.actorEmail.trim() || null : null;
  const searchText = [input.action, input.resourceType, resourceId].filter(Boolean).join(' ').slice(0, 1024);
  const { error } = await getSupabaseAdmin().from('phase44_audit_events').insert({
    company_id: companyId,
    actor: actorName || actorUserId,
    actor_user_id: actorUserId,
    actor_role: actorRole,
    action: input.action.slice(0, 160),
    status: input.result,
    integration_system: input.integrationSystem?.slice(0, 120) || null,
    plant_id: safeUuid(input.plantId),
    production_line_id: safeUuid(input.productionLineId),
    resource_type: input.resourceType?.slice(0, 120) || null,
    resource_id: resourceId,
    request_id: requestId,
    previous_state: input.previousState || null,
    new_state: input.newState || null,
    error_reason: input.errorReason?.slice(0, 240) || null,
    metadata: {
      ...(input.metadata || {}),
      actor_user_id: actorUserId,
      actor_name: actorName,
      actor_role: actorRole,
      actor_email: actorEmail,
    },
    device_metadata: requestDeviceMetadata(input.request),
    search_text: searchText,
  });
  if (error) throw new Error('Audit event could not be recorded.');
  return requestId;
}

export async function recordPermissionDenied(
  context: AuditContext,
  permission: string,
  request?: Request,
): Promise<void> {
  try {
    await writeAuditEvent({
      context,
      action: 'permission.denied',
      result: 'failed',
      resourceType: 'permission',
      resourceId: permission,
      request,
      errorReason: 'The actor role does not grant this permission.',
      metadata: { permission },
    });
  } catch {
    console.warn('phase44_permission_denied_audit_failed', { permission });
  }
}

export async function writeAuditLog({
  companyId,
  actor,
  action,
  status,
  integrationSystem,
  metadata,
}: {
  companyId: string;
  actor: string;
  action: string;
  status: 'success' | 'failed';
  integrationSystem?: string;
  metadata?: Record<string, any>;
}) {
  const actorId = safeUuid(actor);
  const requestIdValue = metadata?.request_id || metadata?.correlation_id || metadata?.erp_import_session_id;
  const requestId = typeof requestIdValue === 'string' && requestIdValue.length <= 128 ? requestIdValue : null;
  const admin = getSupabaseAdmin();
  let actorRole = typeof metadata?.actor_role === 'string' ? metadata.actor_role.slice(0, 80) : null;
  let actorName: string | null = typeof metadata?.actor_name === 'string' ? metadata.actor_name.slice(0, 160) : null;
  let actorEmail: string | null = typeof metadata?.actor_email === 'string' ? metadata.actor_email.slice(0, 254) : null;
  if (actorId && (!actorRole || !actorName || !actorEmail)) {
    const [{ data: company }, { data: seat }, { data: profile }] = await Promise.all([
      admin.from('companies').select('user_id').eq('id', companyId).maybeSingle(),
      admin.from('seats').select('role,full_name,email').eq('company_id', companyId).eq('user_id', actorId).eq('status', 'active').eq('active', true).maybeSingle(),
      admin.from('user_profiles').select('full_name,email').eq('user_id', actorId).maybeSingle(),
    ]);
    actorRole = actorRole || (company?.user_id === actorId ? 'company_admin' : seat?.role || null);
    actorName = actorName || seat?.full_name || profile?.full_name || null;
    actorEmail = actorEmail || seat?.email || profile?.email || null;
  }
  const resourceType = typeof metadata?.resource_type === 'string'
    ? metadata.resource_type
    : action.startsWith('ERP_') ? 'erp_import_sessions' : null;
  const resourceIdValue = metadata?.resource_id || metadata?.erp_import_session_id;
  const { error } = await admin.from('phase44_audit_events').insert({
    company_id: companyId,
    actor: actorName || (actorId || actor),
    actor_user_id: actorId,
    actor_role: actorRole,
    action,
    status,
    integration_system: integrationSystem || null,
    plant_id: safeUuid(metadata?.plant_id || metadata?.plantId),
    production_line_id: safeUuid(metadata?.production_line_id || metadata?.productionLineId),
    resource_type: typeof resourceType === 'string' ? resourceType.slice(0, 120) : null,
    resource_id: typeof resourceIdValue === 'string' ? resourceIdValue.slice(0, 256) : null,
    request_id: typeof requestId === 'string' && requestId.length <= 128 ? requestId : null,
    previous_state: metadata?.previous_state || metadata?.before_state || null,
    new_state: metadata?.new_state || metadata?.after_state || null,
    error_reason: status === 'failed' && typeof metadata?.error_code === 'string' ? metadata.error_code.slice(0, 240) : null,
    metadata: {
      ...(metadata || {}),
      actor_user_id: actorId,
      actor_name: actorName,
      actor_role: actorRole,
      actor_email: actorEmail,
    },
    device_metadata: {},
    search_text: [action, metadata?.resource_type, metadata?.resource_id, integrationSystem].filter(Boolean).join(' ').slice(0, 1024),
  });

  if (error) throw new Error('Audit entry could not be recorded.');
}
