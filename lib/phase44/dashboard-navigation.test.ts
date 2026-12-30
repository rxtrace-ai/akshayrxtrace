import { describe, expect, it } from 'vitest';
import { getPhase44DashboardLinks } from './dashboard-navigation';

const rolePermissions: Record<string, string[]> = {
  company_admin: ['sku.view', 'audit.view', 'export.reports'],
  plant_manager: ['sku.view', 'audit.view', 'export.reports'],
  line_supervisor: ['sku.view', 'audit.view', 'export.reports'],
  auditor: ['sku.view', 'audit.view', 'export.reports'],
  operator: ['sku.view', 'codes.generate', 'aggregation.perform', 'print.execute'],
  viewer: ['sku.view'],
};

describe('Phase 4.4 dashboard navigation', () => {
  it.each([
    ['company_admin', ['/dashboard/analytics', '/dashboard/audit']],
    ['plant_manager', ['/dashboard/analytics', '/dashboard/audit']],
    ['line_supervisor', ['/dashboard/analytics', '/dashboard/audit']],
    ['auditor', ['/dashboard/analytics', '/dashboard/audit']],
    ['operator', ['/dashboard/analytics']],
    ['viewer', ['/dashboard/analytics']],
  ])('shows only permitted links for %s', (role, expectedPaths) => {
    const links = getPhase44DashboardLinks(rolePermissions[role]);
    expect(links.map((link) => link.path)).toEqual(expectedPaths);
  });

  it('uses the requested navigation labels and hides links until permissions load', () => {
    expect(getPhase44DashboardLinks(null)).toEqual([]);
    expect(getPhase44DashboardLinks(['sku.view', 'audit.view'])).toEqual([
      { label: 'Operational Analytics', path: '/dashboard/analytics' },
      { label: 'Audit & Activity', path: '/dashboard/audit' },
    ]);
  });
});
