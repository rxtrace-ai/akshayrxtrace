import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { recordPermissionDenied } from '@/lib/audit';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyForUser } from '@/lib/company/resolve';
import { verifyDeviceAuthToken } from '@/lib/handset-v2/auth';

export type EnterpriseRole = 'company_admin' | 'plant_manager' | 'line_supervisor' | 'operator' | 'auditor' | 'viewer';
export type EnterprisePermission =
  | 'sku.view' | 'sku.manage' | 'codes.generate' | 'sscc.generate' | 'aggregation.perform' | 'aggregation.deaggregate'
  | 'shipment.create' | 'shipment.dispatch' | 'shipment.receive' | 'print.execute' | 'print.manage' | 'plants.manage'
  | 'lines.manage' | 'seats.manage' | 'audit.view' | 'export.epcis' | 'export.reports' | 'regulatory.manage' | 'regulatory.import' | 'regulatory.export' | 'print.review' | 'company.manage';
export type Phase1Context = {
  userId: string;
  companyId: string;
  isOwner: boolean;
  seatRole: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  seatId?: string;
  handsetId?: string;
  handsetPlantId?: string | null;
  handsetLineId?: string | null;
  handsetShipmentDispatchEnabled?: boolean;
};

const ROLE_ALIASES: Record<string, EnterpriseRole> = {
  admin: 'company_admin', company_admin: 'company_admin', owner: 'company_admin',
  plant_manager: 'plant_manager', manager: 'plant_manager',
  line_supervisor: 'line_supervisor', supervisor: 'line_supervisor',
  operator: 'operator', viewer: 'viewer', auditor: 'auditor', auditor_viewer: 'auditor',
};
const ROLE_PERMISSIONS: Record<EnterpriseRole, EnterprisePermission[]> = {
  company_admin: ['sku.view','sku.manage','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','shipment.dispatch','shipment.receive','print.execute','print.manage','plants.manage','lines.manage','seats.manage','audit.view','export.epcis','export.reports','regulatory.manage','regulatory.import','regulatory.export','print.review','company.manage'],
  plant_manager: ['sku.view','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','shipment.dispatch','shipment.receive','print.execute','print.manage','plants.manage','lines.manage','seats.manage','audit.view','export.epcis','export.reports','regulatory.import','regulatory.export','print.review'],
  line_supervisor: ['sku.view','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','print.execute','print.manage','lines.manage','audit.view','export.epcis','export.reports','regulatory.import','regulatory.export','print.review'],
  operator: ['sku.view','codes.generate','sscc.generate','aggregation.perform','shipment.create','shipment.receive','print.execute'],
  auditor: ['sku.view','audit.view','export.epcis','export.reports'],
  viewer: ['sku.view'],
};
export function normalizeEnterpriseRole(role: string | null | undefined, isOwner = false): EnterpriseRole | null {
  if (isOwner) return 'company_admin';
  return role ? ROLE_ALIASES[role.toLowerCase().replace(/[ -]+/g, '_')] || null : null;
}
export function hasEnterprisePermission(role: string | null | undefined, permission: EnterprisePermission, isOwner = false): boolean {
  const normalized = normalizeEnterpriseRole(role, isOwner);
  return Boolean(normalized && ROLE_PERMISSIONS[normalized].includes(permission));
}

function requestId(req?: Request) {
  const supplied = req?.headers.get('x-request-id')?.trim();
  return supplied && supplied.length <= 128 ? supplied : crypto.randomUUID();
}

export function permissionError(code: string, message: string, status: number, req?: Request): NextResponse {
  const id = requestId(req);
  return NextResponse.json({ error: { code, message, request_id: id } }, { status, headers: { 'x-request-id': id } });
}

export async function phase1Context(ownerOnly = false, req?: Request): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  let user: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null = null;
  let authError: unknown = null;
  const authorization = req?.headers.get('authorization');
  if (authorization?.startsWith('Bearer ')) {
    const token = authorization.slice(7).trim();
    const result = token ? await getSupabaseAdmin().auth.getUser(token) : { data: { user: null }, error: new Error('Missing bearer token') };
    user = result.data.user;
    authError = result.error;
  } else {
    const auth = await supabaseServer();
    const result = await auth.auth.getUser();
    user = result.data.user;
    authError = result.error;
  }
  if (authError || !user) return { response: permissionError('UNAUTHORIZED', 'Sign in to continue.', 401, req) };
  const admin = getSupabaseAdmin();
  const resolved = await resolveCompanyForUser(admin, user.id, 'id,deleted_at');
  if (!resolved || resolved.company.deleted_at) return { response: permissionError('FORBIDDEN', 'An active company membership is required.', 403, req) };
  if (ownerOnly && !resolved.isOwner) return { response: permissionError('FORBIDDEN', 'Company Admin access is required.', 403, req) };
  let seatRole: string | null = null;
  let seatId: string | undefined;
  let seatName: string | null = null;
  let seatEmail: string | null = null;
  if (!resolved.isOwner) {
    const { data: seat } = await admin.from('seats').select('id,role,full_name,email').eq('company_id', resolved.companyId).eq('user_id', user.id).eq('status', 'active').eq('active', true).maybeSingle();
    seatRole = String(seat?.role || '').toLowerCase() || null;
    seatId = seat?.id || undefined;
    seatName = typeof seat?.full_name === 'string' ? seat.full_name.trim() || null : null;
    seatEmail = typeof seat?.email === 'string' ? seat.email.trim() || null : null;
    if (!seatId || !normalizeEnterpriseRole(seatRole)) return { response: permissionError('FORBIDDEN', 'Your company seat is inactive or does not have an assigned role.', 403, req) };
  }
  const metadata = user.user_metadata || {};
  let actorName: string | null = [metadata.full_name, metadata.name, metadata.display_name].find((value) => typeof value === 'string' && value.trim()) as string | undefined || null;
  actorName = actorName?.trim() || seatName;
  let actorEmail = (typeof user.email === 'string' ? user.email.trim() || null : null) || seatEmail;
  if (!actorName || !actorEmail) {
    const { data: profile } = await admin.from('user_profiles').select('full_name,email').eq('user_id', user.id).maybeSingle();
    actorName = actorName || (typeof profile?.full_name === 'string' ? profile.full_name.trim() || null : null);
    actorEmail = actorEmail || (typeof profile?.email === 'string' ? profile.email.trim() || null : null);
  }
  return { context: { userId: user.id, companyId: resolved.companyId, isOwner: resolved.isOwner, seatRole, actorName: actorName || null, actorEmail, seatId } };
}

export async function phase1ScanContext(req: Request): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  const device = await verifyDeviceAuthToken(req.headers.get('authorization'));
  if (device.ok) return { context: { userId: device.handsetId, companyId: device.companyId, isOwner: false, seatRole: 'operator', handsetId: device.handsetId, handsetPlantId: device.handset.plant_id ?? null, handsetLineId: device.handset.production_line_id ?? null, handsetShipmentDispatchEnabled: Boolean(device.handset.shipment_dispatch_enabled) } };
  return phase1Context(false, req);
}

export function getCurrentUserRole(context: Phase1Context): EnterpriseRole | null {
  return normalizeEnterpriseRole(context.seatRole, context.isOwner);
}

export function canAccessCompany(context: Phase1Context, companyId: string): boolean {
  return Boolean(companyId && companyId === context.companyId && getCurrentUserRole(context));
}

export async function getAccessiblePlantLineIds(context: Phase1Context): Promise<{ plantIds: string[]; lineIds: string[] }> {
  if (context.handsetId) {
    const plantId = context.handsetPlantId || '';
    const lineId = context.handsetLineId || '';
    return plantId && lineId && await canUseLine(context, plantId, lineId)
      ? { plantIds: [plantId], lineIds: [lineId] }
      : { plantIds: [], lineIds: [] };
  }
  const admin = getSupabaseAdmin();
  const { data: plants, error: plantError } = await admin.from('plants').select('id').eq('company_id', context.companyId).eq('status', 'active');
  if (plantError) return { plantIds: [], lineIds: [] };
  const plantIds: string[] = [];
  const lineIds: string[] = [];
  for (const plant of plants || []) {
    if (!await canUsePlant(context, plant.id)) continue;
    plantIds.push(plant.id);
    const { data: lines } = await admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('plant_id', plant.id).eq('is_active', true);
    for (const line of lines || []) if (await canUseLine(context, plant.id, line.id)) lineIds.push(line.id);
  }
  return { plantIds, lineIds };
}

export async function canAccessGenerationBatch(context: Phase1Context, batch: { company_id?: string; plant_id?: string | null; production_line_id?: string | null }): Promise<boolean> {
  if (batch.company_id && batch.company_id !== context.companyId) return false;
  if (getCurrentUserRole(context) === 'company_admin') return true;
  return Boolean(batch.plant_id && batch.production_line_id && await canUseLine(context, batch.plant_id, batch.production_line_id));
}

export async function getAccessibleTraceCodes(context: Phase1Context): Promise<Set<string>> {
  const role = getCurrentUserRole(context);
  const codes = new Set<string>();
  if (role === 'company_admin') return codes;
  const { lineIds } = await getAccessiblePlantLineIds(context);
  if (!lineIds.length) return codes;
  const admin = getSupabaseAdmin();
  const batchIds: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('code_generation_batches').select('id')
      .eq('company_id', context.companyId).in('production_line_id', lineIds).range(offset, offset + 999);
    if (error) return new Set();
    for (const batch of data || []) batchIds.push(String(batch.id));
    if (!data || data.length < 1000) break;
  }
  for (let start = 0; start < batchIds.length; start += 250) {
    const chunk = batchIds.slice(start, start + 250);
    for (const [table, field] of [['labels_units', 'serial'], ['boxes', 'sscc'], ['cartons', 'sscc'], ['pallets', 'sscc']] as const) {
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await admin.from(table).select(field).eq('company_id', context.companyId).in('generation_batch_id', chunk).range(offset, offset + 999);
        if (error) return new Set();
        for (const row of data || []) { const code = String((row as any)[field] || ''); if (code) codes.add(code); }
        if (!data || data.length < 1000) break;
      }
    }
  }
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('traceability_events').select('payload')
      .eq('company_id', context.companyId).eq('event_type', 'aggregation').in('production_line_id', lineIds)
      .order('event_time', { ascending: false }).range(offset, offset + 999);
    if (error) return new Set();
    for (const event of data || []) {
      const payload = event.payload as Record<string, unknown> | null;
      const parent = typeof payload?.['rxtrace:parentCode'] === 'string' ? String(payload['rxtrace:parentCode']) : '';
      if (parent) codes.add(parent);
      const children = Array.isArray(payload?.['rxtrace:children']) ? payload['rxtrace:children'] as Array<Record<string, unknown>> : [];
      for (const child of children) for (const field of ['serial','sscc']) if (typeof child?.[field] === 'string') codes.add(String(child[field]));
    }
    if (!data || data.length < 1000) break;
  }
  return codes;
}

export async function canAccessTraceCode(context: Phase1Context, code: string): Promise<boolean> {
  if (getCurrentUserRole(context) === 'company_admin') return true;
  const normalized = code.trim();
  if (!normalized) return false;
  const admin = getSupabaseAdmin();
  for (const [table, field] of [['labels_units', 'serial'], ['boxes', 'sscc'], ['cartons', 'sscc'], ['pallets', 'sscc']] as const) {
    const { data: row, error } = await admin.from(table).select('generation_batch_id').eq('company_id', context.companyId).eq(field, normalized).limit(1).maybeSingle();
    if (error) return false;
    if (row?.generation_batch_id) {
      const { data: batch, error: batchError } = await admin.from('code_generation_batches').select('company_id,plant_id,production_line_id')
        .eq('company_id', context.companyId).eq('id', row.generation_batch_id).maybeSingle();
      if (batchError) return false;
      if (batch && await canAccessGenerationBatch(context, batch)) return true;
    }
  }
  return (await getAccessibleTraceCodes(context)).has(normalized);
}

export function canPerformAction(context: Phase1Context, permission: EnterprisePermission): boolean {
  return hasPermission(context, permission);
}

export function requirePermission(context: Phase1Context, permission: EnterprisePermission, req?: Request): NextResponse | null {
  if (hasPermission(context, permission)) return null;
  void recordPermissionDenied(context, permission, req);
  return permissionError('FORBIDDEN', 'Your role does not allow this action.', 403, req);
}

export async function requirePlantAccess(context: Phase1Context, plantId: string | null, req?: Request): Promise<NextResponse | null> {
  return await canAccessPlant(context, plantId)
    ? null
    : permissionError('FORBIDDEN', 'You do not have access to this plant.', 403, req);
}

export async function requireLineAccess(context: Phase1Context, plantId: string | null, lineId: string | null, req?: Request): Promise<NextResponse | null> {
  return await canAccessLine(context, plantId, lineId)
    ? null
    : permissionError('FORBIDDEN', 'You do not have access to this production line.', 403, req);
}

export async function canUsePlant(context: Phase1Context, plantId: string | null): Promise<boolean> {
  if (context.handsetId) {
    if (!plantId || !context.handsetPlantId || context.handsetPlantId !== plantId) return false;
    const { data: plant } = await getSupabaseAdmin().from('plants').select('id').eq('id', plantId).eq('company_id', context.companyId).eq('status', 'active').maybeSingle();
    return Boolean(plant);
  }
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (!role) return false;
  if (!plantId) return role === 'company_admin';
  const admin = getSupabaseAdmin();
  const { data: plant, error } = await admin.from('plants').select('id,status').eq('id', plantId).eq('company_id', context.companyId).maybeSingle();
  if (error || !plant) return false;
  if (plant.status !== 'active') return false;
  if (role === 'company_admin') return true;
  if (!context.seatId) return false;
  if (role === 'line_supervisor') return canUseAnyLineAtPlant(context, plantId);
  const { data: assignment } = await admin.from('seat_plant_assignments').select('id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('status', 'active').maybeSingle();
  return Boolean(assignment) || (role === 'operator' && await canUseAnyLineAtPlant(context, plantId));
}

export const canAccessPlant = canUsePlant;

async function canUseAnyLineAtPlant(context: Phase1Context, plantId: string): Promise<boolean> {
  if (!context.seatId) return false;
  const admin = getSupabaseAdmin();
  const { data } = await admin.from('seat_line_assignments').select('id,plant_id,plant_production_lines!inner(is_active)').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('status', 'active').eq('plant_production_lines.is_active', true).limit(1);
  return Boolean(data?.length);
}

export async function canUseLine(context: Phase1Context, plantId: string | null, lineId: string | null): Promise<boolean> {
  if (!plantId || !lineId || !await canUsePlant(context, plantId)) return false;
  const admin = getSupabaseAdmin();
  const { data: line, error } = await admin.from('plant_production_lines').select('id,is_active').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', lineId).maybeSingle();
  if (error || !line) return false;
  if (!line.is_active) return false;
  if (context.handsetId) return context.handsetLineId === lineId;
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (role === 'company_admin' || role === 'plant_manager' || role === 'auditor' || role === 'viewer') return true;
  if (!context.seatId) return false;
  const { data: assignment } = await admin.from('seat_line_assignments').select('id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('production_line_id', lineId).eq('status', 'active').maybeSingle();
  return Boolean(assignment);
}

export const canAccessLine = canUseLine;

export function hasPermission(context: Phase1Context, permission: EnterprisePermission): boolean {
  if (context.handsetId && permission === 'shipment.dispatch') return context.handsetShipmentDispatchEnabled === true;
  return hasEnterprisePermission(context.seatRole, permission, context.isOwner);
}
