import { describe, expect, it } from 'vitest';
import { getSerialPayloadAdapter } from './serialPayloadAdapters';

const payload = '0109506000134352112501021727010210LOT-1\u001d21EXTERNAL-1';
const fields = { gtin: '09506000134352', batch: 'LOT-1', serial: 'EXTERNAL-1', mfd: '2025-01-02', expiry: '2027-01-02' };

describe('serial import payload adapters', () => {
  it('validates an optional complete generic GS1 payload against SKU Master and original serial', () => {
    expect(getSerialPayloadAdapter('csv')?.validate(payload, fields)).toMatchObject({ valid: true, provider_status: 'validated' });
    expect(getSerialPayloadAdapter('csv')?.validate(payload, { ...fields, serial: 'OTHER' }).valid).toBe(false);
  });

  it('reports TrustTags payload checks as provider unverified while preserving generic GS1 validation', () => {
    expect(getSerialPayloadAdapter('trusttags')?.validate(payload, fields)).toMatchObject({ valid: true, provider_status: 'provider_unverified' });
    expect(getSerialPayloadAdapter('trusttags')?.validate('not-gs1', fields).valid).toBe(false);
  });

  it('returns no adapter for unsupported providers', () => {
    expect(getSerialPayloadAdapter('unknown-provider')).toBeNull();
  });
});
