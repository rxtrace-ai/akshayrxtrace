import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePayload } from '@/lib/parsePayload';
import { hasPermission } from '@/lib/phase1/auth';

const fixtures = JSON.parse(readFileSync(resolve(process.cwd(), 'test-fixtures/scanner-payloads.json'), 'utf8')) as Array<Record<string, string>>;

describe('scanner compatibility fixtures', () => {
  for (const fixture of fixtures) {
    it(`parses ${fixture.id}`, () => {
      const result = parsePayload(fixture.raw);
      expect(result.mode).toBe(fixture.mode);
      if (result.mode === 'INVALID') return;
      const data: any = result.parsed;
      for (const field of ['gtin', 'sscc', 'serial', 'batch'] as const) if (fixture[field]) expect(data[field] ?? data[`${field}No`]).toBe(fixture[field]);
    });
  }

  it('allows handset dispatch only after the company admin assigned it', () => {
    const handset = { userId: 'handset-1', companyId: 'company-1', isOwner: false, seatRole: 'operator', handsetId: 'handset-1' };
    expect(hasPermission({ ...handset, handsetShipmentDispatchEnabled: false }, 'shipment.dispatch')).toBe(false);
    expect(hasPermission({ ...handset, handsetShipmentDispatchEnabled: true }, 'shipment.dispatch')).toBe(true);
  });
});
