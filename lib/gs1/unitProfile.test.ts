import { describe, expect, it } from 'vitest';
import { buildProfileAwareUnitGs1, validateUnitCodeProfile } from './unitProfile';

const fields = {
  gtin: '09506000134352', batch: 'LOT-1', serial: 'EXTERNAL-1',
  expiry: '2027-01-02', mfd: '2025-01-02',
};

describe('profile aware unit GS1 builder', () => {
  it('uses the same Universal GS1 structure for generated and imported serials, with MRP kept outside the payload', () => {
    const skuMaster = { ...fields, mrp: '12.50' };
    const generatedPayload = buildProfileAwareUnitGs1({ key: 'universal-gs1' }, { ...skuMaster, serial: 'GEN-1' });
    const importedPayload = buildProfileAwareUnitGs1({ key: 'universal-gs1' }, skuMaster);

    expect(generatedPayload).toBe('0109506000134352112501021727010210LOT-1\u001d21GEN-1');
    expect(importedPayload).toBe('0109506000134352112501021727010210LOT-1\u001d21EXTERNAL-1');
    expect(generatedPayload).not.toContain('12.50');
    expect(importedPayload).not.toContain('12.50');
  });

  it('applies configured country profile requirements before building a payload', () => {
    const profile = {
      key: 'kenya-configurable-v1' as const,
      configuration: {
        fields: { productRegistration: true, manufacturingSiteGln: false, batch: true, mfd: true, expiry: true },
        identifiers: {},
      },
    };
    expect(validateUnitCodeProfile(profile, fields)).toContain('Product registration identifier is required by this profile');
    expect(() => buildProfileAwareUnitGs1(profile, fields)).toThrow(/Product registration identifier is required/);
    expect(buildProfileAwareUnitGs1(profile, { ...fields, productRegistration: 'REG-1' })).toContain('21EXTERNAL-1');
  });
});
