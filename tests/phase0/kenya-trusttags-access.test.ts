import { describe, expect, it } from 'vitest';
import { regulatoryExchangeAccess } from '@/lib/regulatory/access';

describe('Kenya / TrustTags role access', () => {
  it('keeps viewers to permitted read-only summaries and hides exchange history', () => {
    expect(regulatoryExchangeAccess('viewer')).toMatchObject({
      canView: false,
      canCreate: false,
      canDownload: false,
      canImport: false,
      canConfigure: false,
    });
  });

  it('lets auditors view and download history without creating or configuring', () => {
    expect(regulatoryExchangeAccess('auditor')).toMatchObject({
      canView: true,
      canCreate: false,
      canDownload: true,
      canImport: false,
      canConfigure: false,
    });
  });

  it('lets assigned operational roles create and import with shipment scoping', () => {
    expect(regulatoryExchangeAccess('line_supervisor')).toMatchObject({
      canView: true,
      canCreate: true,
      canDownload: true,
      canImport: true,
      requiresShipment: true,
      isLineSupervisor: true,
    });
    expect(regulatoryExchangeAccess('supervisor').isLineSupervisor).toBe(true);
    expect(regulatoryExchangeAccess('manager').requiresShipment).toBe(true);
    expect(regulatoryExchangeAccess('plant_manager').requiresShipment).toBe(true);
  });

  it('gives company owners full admin access', () => {
    expect(regulatoryExchangeAccess(null, true)).toMatchObject({
      canView: true,
      canCreate: true,
      canDownload: true,
      canImport: true,
      canConfigure: true,
    });
  });
});
