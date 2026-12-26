import { validateGTIN } from '@/lib/gs1/gtin';

export type KenyaProfile = {
  country: 'KE';
  profileId: string;
  active: boolean;
  fields: { productRegistration: boolean; manufacturingSiteGln: boolean; batch: boolean; mfd: boolean; expiry: boolean };
  identifiers: { productRegistration?: string; manufacturingSiteGln?: string };
};

export type KenyaSubmissionStatus = 'draft' | 'pending' | 'accepted' | 'rejected' | 'warning' | 'not_connected';

export const KENYA_DEFAULT_PROFILE: KenyaProfile = {
  country: 'KE',
  profileId: 'kenya-configurable-v1',
  active: true,
  fields: { productRegistration: true, manufacturingSiteGln: false, batch: true, mfd: true, expiry: true },
  identifiers: {},
};

export function validateKenyaBatch(profile: KenyaProfile, input: {
  gtin: string; batch: string; mfd?: string | null; expiry: string;
  productRegistration?: string | null; manufacturingSiteGln?: string | null;
}): string[] {
  const errors: string[] = [];
  if (!profile.active) errors.push('Kenya compliance profile is disabled');
  if (!validateGTIN(input.gtin).valid) errors.push('A valid GS1 GTIN is required');
  if (profile.fields.batch && !input.batch.trim()) errors.push('Batch/lot number is required');
  if (profile.fields.mfd && !input.mfd) errors.push('Manufacturing date is required');
  if (profile.fields.expiry && !input.expiry) errors.push('Expiry date is required');
  if (profile.fields.productRegistration && !(input.productRegistration || profile.identifiers.productRegistration)) {
    errors.push('Product registration identifier is required by this profile');
  }
  const registration = input.productRegistration || profile.identifiers.productRegistration;
  if (registration && (registration.length > 80 || /[\x00-\x1f]/.test(registration))) errors.push('Product registration identifier is invalid');
  const gln = input.manufacturingSiteGln || profile.identifiers.manufacturingSiteGln;
  if (profile.fields.manufacturingSiteGln && !gln) {
    errors.push('Manufacturing-site GLN is required by this profile');
  }
  if (gln && (!/^\d{13}$/.test(gln) || !validateGTIN(gln).valid)) errors.push('Manufacturing-site GLN must be a valid 13-digit GS1 identifier');
  if (input.mfd && input.expiry && input.mfd > input.expiry) errors.push('Manufacturing date must not be after expiry');
  return errors;
}
