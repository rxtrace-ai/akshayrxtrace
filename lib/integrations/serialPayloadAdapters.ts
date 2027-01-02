import { parseGS1 } from '@/lib/parseGS1';
import { validateGTIN } from '@/lib/gs1/gtin';

export type ExternalUnitPayloadFields = {
  gtin: string;
  batch: string;
  serial: string;
  expiry: string;
  mfd?: string | null;
};

export type ExternalPayloadValidation = {
  valid: boolean;
  provider_status: 'validated' | 'provider_unverified' | 'unsupported';
  message?: string;
};

function expectedGs1Date(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `20${match[1].slice(-2)}-${match[2]}-${match[3]}` : value;
}

function validateCompleteGs1Payload(payload: string, expected: ExternalUnitPayloadFields): string | null {
  if (!payload.trim()) return 'Payload is empty';
  let parsed;
  try { parsed = parseGS1(payload); }
  catch { return 'Payload is not a readable GS1 unit payload'; }
  if (!parsed.parsed || !parsed.gtin) return 'Payload is not a complete GS1 unit payload';
  const actualGtin = validateGTIN(parsed.gtin);
  const expectedGtin = validateGTIN(expected.gtin);
  if (!actualGtin.valid || !expectedGtin.valid || actualGtin.normalized !== expectedGtin.normalized) return 'Payload GTIN does not match the selected SKU Master';
  if (parsed.batchNo !== expected.batch) return 'Payload batch does not match the selected SKU Master';
  if (parsed.serialNo !== expected.serial) return 'Payload serial does not match the supplied serial_number';
  if (parsed.expiryDate !== expectedGs1Date(expected.expiry)) return 'Payload expiry does not match the selected SKU Master';
  if (parsed.mfgDate && parsed.mfgDate !== expectedGs1Date(expected.mfd || '')) return 'Payload manufacturing date does not match the selected SKU Master';
  return null;
}

export interface SerialPayloadAdapter {
  readonly providerKey: string;
  validate(payload: string, expected: ExternalUnitPayloadFields): ExternalPayloadValidation;
}

export class CsvGs1PayloadAdapter implements SerialPayloadAdapter {
  readonly providerKey = 'csv';
  validate(payload: string, expected: ExternalUnitPayloadFields): ExternalPayloadValidation {
    const error = validateCompleteGs1Payload(payload, expected);
    return error ? { valid: false, provider_status: 'validated', message: error } : { valid: true, provider_status: 'validated' };
  }
}

/** TrustTags has no approved payload contract in this repository. Check GS1 identity only and report provider validation as unverified. */
export class TrustTagsSerialPayloadAdapter implements SerialPayloadAdapter {
  readonly providerKey = 'trusttags';
  validate(payload: string, expected: ExternalUnitPayloadFields): ExternalPayloadValidation {
    const error = validateCompleteGs1Payload(payload, expected);
    return error
      ? { valid: false, provider_status: 'provider_unverified', message: error }
      : { valid: true, provider_status: 'provider_unverified', message: 'Payload identity matches GS1 fields; TrustTags-specific approval is unverified.' };
  }
}

const adapters: Record<string, SerialPayloadAdapter> = {
  csv: new CsvGs1PayloadAdapter(),
  trusttags: new TrustTagsSerialPayloadAdapter(),
};

export function getSerialPayloadAdapter(providerKey: string): SerialPayloadAdapter | null {
  return adapters[providerKey] || null;
}
