import { describe, expect, it } from 'vitest';
import { hasEnterprisePermission, normalizeEnterpriseRole } from './auth';

describe('enterprise role permissions', () => {
  it('maps legacy roles into the existing enterprise role model', () => {
    expect(normalizeEnterpriseRole('admin')).toBe('company_admin');
    expect(normalizeEnterpriseRole('viewer')).toBe('viewer');
    expect(normalizeEnterpriseRole('auditor_viewer')).toBe('auditor');
    expect(normalizeEnterpriseRole('line-supervisor')).toBe('line_supervisor');
  });

  it('grants operator production work without security management', () => {
    expect(hasEnterprisePermission('operator', 'aggregation.perform')).toBe(true);
    expect(hasEnterprisePermission('operator', 'sscc.generate')).toBe(true);
    expect(hasEnterprisePermission('operator', 'plants.manage')).toBe(false);
    expect(hasEnterprisePermission('operator', 'seats.manage')).toBe(false);
  });

  it('keeps auditor access read only', () => {
    expect(hasEnterprisePermission('auditor', 'audit.view')).toBe(true);
    expect(hasEnterprisePermission('auditor', 'export.epcis')).toBe(true);
    expect(hasEnterprisePermission('auditor', 'print.execute')).toBe(false);
    expect(hasEnterprisePermission('auditor', 'aggregation.deaggregate')).toBe(false);
  });

  it('treats the company owner as company admin', () => {
    expect(hasEnterprisePermission(null, 'lines.manage', true)).toBe(true);
  });
});
