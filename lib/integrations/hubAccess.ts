import { canUseLine, canUsePlant, getCurrentUserRole, type Phase1Context } from '@/lib/phase1/auth';

export function canViewIntegrationHub(context: Phase1Context): boolean {
  return ['company_admin','plant_manager','line_supervisor','auditor','viewer'].includes(getCurrentUserRole(context) || '');
}

export function canManageIntegration(context: Phase1Context): boolean {
  return ['company_admin','plant_manager'].includes(getCurrentUserRole(context) || '');
}

export function canManageIntegrationCredentials(context: Phase1Context): boolean {
  return getCurrentUserRole(context) === 'company_admin';
}

export async function canAccessIntegrationScope(context: Phase1Context, plantId: string | null, lineId: string | null, forWrite = false): Promise<boolean> {
  const role = getCurrentUserRole(context);
  if (role === 'company_admin') {
    if (!plantId) return !lineId;
    return await canUsePlant(context,plantId) && (!lineId || await canUseLine(context,plantId,lineId));
  }
  if (forWrite && role !== 'plant_manager') return false;
  if (!forWrite && (role === 'auditor' || role === 'viewer')) return true;
  if (role === 'plant_manager') return Boolean(plantId && await canUsePlant(context, plantId) && (!lineId || await canUseLine(context, plantId, lineId)));
  if (!plantId || !lineId) return false;
  return await canUsePlant(context, plantId) && await canUseLine(context, plantId, lineId);
}
