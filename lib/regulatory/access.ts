import { normalizeEnterpriseRole } from '@/lib/phase1/auth';

export function regulatoryExchangeAccess(role: string | null | undefined, isOwner = false) {
  const normalized = normalizeEnterpriseRole(role, isOwner);
  const canView = Boolean(normalized && ['company_admin','plant_manager','line_supervisor','auditor'].includes(normalized));
  const canCreate = Boolean(normalized && ['company_admin','plant_manager','line_supervisor'].includes(normalized));
  const isViewerAlias = String(role || '').trim().toLowerCase().replace(/[ -]+/g, '_') === 'viewer';
  return {
    canView,
    canCreate,
    canDownload: canView && !isViewerAlias,
    canImport: canCreate,
    canConfigure: normalized === 'company_admin',
    requiresShipment: normalized === 'plant_manager' || normalized === 'line_supervisor',
    isLineSupervisor: normalized === 'line_supervisor',
  };
}
