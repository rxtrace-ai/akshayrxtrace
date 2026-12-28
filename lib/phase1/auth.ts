import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyForUser } from '@/lib/company/resolve';
import { verifyDeviceAuthToken } from '@/lib/handset-v2/auth';

export type EnterpriseRole = 'company_admin' | 'plant_manager' | 'line_supervisor' | 'operator' | 'auditor';
export type EnterprisePermission =
  | 'sku.view' | 'sku.manage' | 'codes.generate' | 'sscc.generate' | 'aggregation.perform' | 'aggregation.deaggregate'
  | 'shipment.create' | 'shipment.dispatch' | 'shipment.receive' | 'print.execute' | 'print.manage' | 'plants.manage'
  | 'lines.manage' | 'seats.manage' | 'audit.view' | 'export.epcis' | 'export.reports' | 'regulatory.manage';
export type Phase1Context = { userId: string; companyId: string; isOwner: boolean; seatRole: string | null; seatId?: string; handsetId?: string };

const ROLE_ALIASES: Record<string, EnterpriseRole> = {
  admin: 'company_admin', company_admin: 'company_admin', owner: 'company_admin',
  plant_manager: 'plant_manager', manager: 'plant_manager',
  line_supervisor: 'line_supervisor', supervisor: 'line_supervisor',
  operator: 'operator', viewer: 'auditor', auditor: 'auditor', auditor_viewer: 'auditor',
};
const ROLE_PERMISSIONS: Record<EnterpriseRole, EnterprisePermission[]> = {
  company_admin: ['sku.view','sku.manage','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','shipment.dispatch','shipment.receive','print.execute','print.manage','plants.manage','lines.manage','seats.manage','audit.view','export.epcis','export.reports','regulatory.manage'],
  plant_manager: ['sku.view','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','shipment.dispatch','shipment.receive','print.execute','print.manage','lines.manage','audit.view','export.epcis','export.reports'],
  line_supervisor: ['sku.view','codes.generate','sscc.generate','aggregation.perform','aggregation.deaggregate','shipment.create','print.execute','print.manage','audit.view','export.epcis','export.reports'],
  operator: ['sku.view','codes.generate','sscc.generate','aggregation.perform','shipment.create','print.execute'],
  auditor: ['sku.view','audit.view','export.epcis','export.reports'],
};
export function normalizeEnterpriseRole(role: string | null | undefined, isOwner = false): EnterpriseRole | null {
  if (isOwner) return 'company_admin';
  return role ? ROLE_ALIASES[role.toLowerCase().replace(/[ -]+/g, '_')] || null : null;
}
export function hasEnterprisePermission(role: string | null | undefined, permission: EnterprisePermission, isOwner = false): boolean {
  const normalized = normalizeEnterpriseRole(role, isOwner);
  return Boolean(normalized && ROLE_PERMISSIONS[normalized].includes(permission));
}

export async function phase1Context(ownerOnly = false): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  const auth = await supabaseServer();
  const { data: { user }, error } = await auth.auth.getUser();
  if (error || !user) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  const admin = getSupabaseAdmin();
  const resolved = await resolveCompanyForUser(admin, user.id, 'id');
  if (!resolved) return { response: NextResponse.json({ error: 'Company membership required' }, { status: 403 }) };
  if (ownerOnly && !resolved.isOwner) return { response: NextResponse.json({ error: 'Company owner access required' }, { status: 403 }) };
  let seatRole: string | null = null;
  let seatId: string | undefined;
  if (!resolved.isOwner) {
    const { data: seat } = await admin.from('seats').select('id,role').eq('company_id', resolved.companyId).eq('user_id', user.id).eq('status', 'active').eq('active', true).maybeSingle();
    seatRole = String(seat?.role || '').toLowerCase() || null;
    seatId = seat?.id || undefined;
  }
  return { context: { userId: user.id, companyId: resolved.companyId, isOwner: resolved.isOwner, seatRole, seatId } };
}

export async function phase1ScanContext(req: Request): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  try {
    const device = await verifyDeviceAuthToken(req.headers.get('authorization'));
  if (device.ok) return { context: { userId: device.handsetId, companyId: device.companyId, isOwner: false, seatRole: 'operator', handsetId: device.handsetId } };
  } catch {
    // Keep the existing cookie-authenticated user path available when device auth is not configured.
  }
  return phase1Context(false);
}

export async function canUsePlant(context: Phase1Context, plantId: string | null): Promise<boolean> {
  if (context.handsetId) return !plantId;
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (!role) return false;
  if (!plantId) return role === 'company_admin' || role === 'auditor';
  const admin = getSupabaseAdmin();
  const { data: plant, error } = await admin.from('plants').select('id,status').eq('id', plantId).eq('company_id', context.companyId).maybeSingle();
  if (error || !plant) return false;
  if (plant.status !== 'active') return false;
  if (role === 'company_admin' || role === 'auditor') return true;
  if (!context.seatId) return false;
  if (role === 'line_supervisor') return canUseAnyLineAtPlant(context, plantId);
  const { data: assignment } = await admin.from('seat_plant_assignments').select('id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('status', 'active').maybeSingle();
  return Boolean(assignment) || (role === 'operator' && await canUseAnyLineAtPlant(context, plantId));
}

async function canUseAnyLineAtPlant(context: Phase1Context, plantId: string): Promise<boolean> {
  if (!context.seatId) return false;
  const admin = getSupabaseAdmin();
  const { data } = await admin.from('seat_line_assignments').select('id,plant_id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('status', 'active').limit(1);
  return Boolean(data?.length);
}

export async function canUseLine(context: Phase1Context, plantId: string | null, lineId: string | null): Promise<boolean> {
  if (!plantId || !lineId || !await canUsePlant(context, plantId)) return false;
  const admin = getSupabaseAdmin();
  const { data: line, error } = await admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', lineId).maybeSingle();
  if (error || !line) return false;
  const role = normalizeEnterpriseRole(context.seatRole, context.isOwner);
  if (role === 'company_admin' || role === 'plant_manager' || role === 'auditor') return true;
  if (!context.seatId) return role === 'operator';
  const { data: assignment } = await admin.from('seat_line_assignments').select('id').eq('company_id', context.companyId).eq('seat_id', context.seatId).eq('plant_id', plantId).eq('production_line_id', lineId).eq('status', 'active').maybeSingle();
  return Boolean(assignment);
}

export function hasPermission(context: Phase1Context, permission: EnterprisePermission): boolean {
  return hasEnterprisePermission(context.seatRole, permission, context.isOwner);
}
