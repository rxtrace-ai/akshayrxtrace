import { hasEnterprisePermission, normalizeEnterpriseRole } from '@/lib/phase1/auth';

export function regulatoryExchangeAccess(role: string | null | undefined, isOwner = false) {
  const normalized = normalizeEnterpriseRole(role, isOwner);
  const canView = hasEnterprisePermission(role, 'export.epcis', isOwner) || hasEnterprisePermission(role, 'audit.view', isOwner);
  const canCreate = hasEnterprisePermission(role, 'regulatory.export', isOwner);
  const isViewerAlias = normalized === 'viewer';
  return {
    canView,
    canCreate,
    canDownload: canView && !isViewerAlias,
    canImport: hasEnterprisePermission(role, 'regulatory.import', isOwner),
    canConfigure: normalized === 'company_admin',
    requiresShipment: normalized === 'plant_manager' || normalized === 'line_supervisor',
    requiresPlant: normalized === 'plant_manager' || normalized === 'line_supervisor' || normalized === 'auditor',
    isLineSupervisor: normalized === 'line_supervisor',
  };
}
