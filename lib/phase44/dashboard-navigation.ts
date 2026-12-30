export type Phase44DashboardLink = {
  label: string;
  path: string;
};

const OPERATIONAL_SUMMARY_PERMISSIONS = [
  'audit.view',
  'export.reports',
  'codes.generate',
  'aggregation.perform',
  'print.execute',
  'sku.view',
] as const;

export const PHASE44_DASHBOARD_LINKS: readonly Phase44DashboardLink[] = [
  { label: 'Operational Analytics', path: '/dashboard/analytics' },
  { label: 'Audit & Activity', path: '/dashboard/audit' },
];

export function getPhase44DashboardLinks(permissions: readonly string[] | null): Phase44DashboardLink[] {
  if (!permissions) return [];

  const granted = new Set(permissions);
  return PHASE44_DASHBOARD_LINKS.filter((link) => {
    if (link.path === '/dashboard/audit') return granted.has('audit.view');
    if (link.path === '/dashboard/analytics') return OPERATIONAL_SUMMARY_PERMISSIONS.some((permission) => granted.has(permission));
    return false;
  });
}
