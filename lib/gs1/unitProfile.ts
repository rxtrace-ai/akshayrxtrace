import { KENYA_DEFAULT_PROFILE, validateKenyaBatch, type KenyaProfile } from '@/lib/compliance/kenya';
import { buildUniversalGs1 } from '@/lib/gs1/universal';

export type UnitCodeProfile =
  | { key: 'universal-gs1' }
  | { key: 'kenya-configurable-v1'; configuration?: Partial<KenyaProfile> };

export type UnitGs1Fields = {
  gtin: string;
  batch: string;
  serial: string;
  expiry: string;
  mfd?: string | null;
  productRegistration?: string | null;
  manufacturingSiteGln?: string | null;
};

export type UnitProfileValidationFields = Omit<UnitGs1Fields, 'serial'> & { serial?: string };

export function validateUnitCodeProfile(profile: UnitCodeProfile, fields: UnitProfileValidationFields): string[] {
  if (profile.key === 'universal-gs1') return [];
  const configured = profile.configuration || {};
  const kenya: KenyaProfile = {
    ...KENYA_DEFAULT_PROFILE,
    ...configured,
    country: 'KE',
    profileId: 'kenya-configurable-v1',
    active: configured.active !== false,
    fields: { ...KENYA_DEFAULT_PROFILE.fields, ...(configured.fields || {}) },
    identifiers: { ...KENYA_DEFAULT_PROFILE.identifiers, ...(configured.identifiers || {}) },
  };
  return validateKenyaBatch(kenya, fields);
}

export function buildProfileAwareUnitGs1(profile: UnitCodeProfile, fields: UnitGs1Fields): string {
  const errors = validateUnitCodeProfile(profile, fields);
  if (errors.length) throw new Error(errors.join('; '));
  return buildUniversalGs1(fields);
}

export function unitCodeProfileForKey(key: string, configuration?: Partial<KenyaProfile>): UnitCodeProfile {
  if (key === 'universal-gs1') return { key };
  if (key === 'kenya-configurable-v1') return { key, configuration };
  throw new Error(`Unsupported unit code profile: ${key}`);
}
