export type IntegrationViewerRole = 'company_admin'|'plant_manager'|'line_supervisor'|'auditor'|'viewer'|'operator'|string|null;

export function canSeeIntegrationHub(role: IntegrationViewerRole): boolean {
  return ['company_admin','plant_manager','line_supervisor','auditor','viewer'].includes(String(role || ''));
}
