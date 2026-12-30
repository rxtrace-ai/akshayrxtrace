import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  canUseLine,
  canUsePlant,
  getAccessiblePlantLineIds,
  getCurrentUserRole,
  permissionError,
  phase1Context,
  type Phase1Context,
} from '@/lib/phase1/auth';
import type { NextResponse } from 'next/server';

export type OperationalContextSelection = {
  plantId?: string | null;
  lineId?: string | null;
  requirePlant?: boolean;
  requireLine?: boolean;
};

export type ResolvedOperationalContext = {
  context: Phase1Context;
  companyId: string;
  plantId: string | null;
  lineId: string | null;
  plantName: string | null;
  lineName: string | null;
  role: ReturnType<typeof getCurrentUserRole>;
};

export type OperationalContextResult = {
  operationalContext?: ResolvedOperationalContext;
  response?: NextResponse;
};

export async function validatePlantLineOwnership(companyId: string, plantId: string, lineId: string) {
  const admin = getSupabaseAdmin();
  const [{ data: plant, error: plantError }, { data: line, error: lineError }] = await Promise.all([
    admin.from('plants').select('id,name,status').eq('company_id', companyId).eq('id', plantId).maybeSingle(),
    admin.from('plant_production_lines').select('id,plant_id,name,is_active').eq('company_id', companyId).eq('id', lineId).maybeSingle(),
  ]);
  if (plantError || lineError) return { ok: false as const, unavailable: true as const, plantName: null, lineName: null };
  if (!plant || !line || line.plant_id !== plant.id || plant.status !== 'active' || !line.is_active) {
    return { ok: false as const, unavailable: false as const, plantName: null, lineName: null };
  }
  return { ok: true as const, unavailable: false as const, plantName: String(plant.name), lineName: String(line.name) };
}

export async function validateUserPlantLineAccess(context: Phase1Context, plantId: string, lineId?: string | null) {
  if (!await canUsePlant(context, plantId)) return { ok: false as const, scope: 'plant' as const };
  if (lineId && !await canUseLine(context, plantId, lineId)) return { ok: false as const, scope: 'line' as const };
  return { ok: true as const };
}

export async function resolveOperationalContext(
  req?: Request,
  selection: OperationalContextSelection = {},
): Promise<OperationalContextResult> {
  const auth = await phase1Context(false, req);
  if (!auth.context) return { response: auth.response };
  const context = auth.context;
  const role = getCurrentUserRole(context);
  const accessible = await getAccessiblePlantLineIds(context);
  let plantId = selection.plantId?.trim() || null;
  let lineId = selection.lineId?.trim() || null;

  if (!plantId && selection.requirePlant && accessible.plantIds.length === 1) plantId = accessible.plantIds[0];
  if (!plantId && selection.requirePlant) return { response: permissionError('PLANT_REQUIRED', 'Select a plant to continue.', 400, req) };
  if (plantId) {
    const access = await validateUserPlantLineAccess(context, plantId);
    if (!access.ok) return { response: permissionError('FORBIDDEN', 'You do not have access to this plant.', 403, req) };
  }

  if (!lineId && selection.requireLine && plantId) {
    const linesAtPlant = accessible.lineIds.filter((id) => {
      // The selected line's plant relationship is verified below before returning.
      return Boolean(id);
    });
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('plant_id', plantId).eq('is_active', true).in('id', linesAtPlant);
    if (error) return { response: permissionError('UNAVAILABLE', 'Unable to load your production lines.', 500, req) };
    if (data?.length === 1) lineId = String(data[0].id);
  }
  if (!lineId && selection.requireLine) return { response: permissionError('LINE_REQUIRED', 'Select a production line to continue.', 400, req) };

  let plantName: string | null = null;
  let lineName: string | null = null;
  if (plantId && lineId) {
    const ownership = await validatePlantLineOwnership(context.companyId, plantId, lineId);
    if (ownership.unavailable) return { response: permissionError('UNAVAILABLE', 'Unable to verify your production line.', 500, req) };
    if (!ownership.ok) return { response: permissionError('INVALID_LINE_PLANT', 'This production line does not belong to the selected plant.', 400, req) };
    const access = await validateUserPlantLineAccess(context, plantId, lineId);
    if (!access.ok) return { response: permissionError('FORBIDDEN', access.scope === 'plant' ? 'You do not have access to this plant.' : 'You do not have access to this production line.', 403, req) };
    plantName = ownership.plantName;
    lineName = ownership.lineName;
  } else if (plantId) {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.from('plants').select('name').eq('company_id', context.companyId).eq('id', plantId).maybeSingle();
    if (error) return { response: permissionError('UNAVAILABLE', 'Unable to verify your plant.', 500, req) };
    plantName = data?.name ? String(data.name) : null;
  }

  return { operationalContext: { context, companyId: context.companyId, plantId, lineId, plantName, lineName, role } };
}

export async function requirePlantContext(req?: Request, plantId?: string | null) {
  return resolveOperationalContext(req, { plantId, requirePlant: true });
}

export async function requireLineContext(req?: Request, plantId?: string | null, lineId?: string | null) {
  return resolveOperationalContext(req, { plantId, lineId, requirePlant: true, requireLine: true });
}
