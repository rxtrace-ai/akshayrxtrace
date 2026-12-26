import { validateGTIN } from '@/lib/gs1/gtin';

export const GS = String.fromCharCode(29);

export type UniversalGs1Input = {
  gtin: string;
  batch: string;
  serial: string;
  expiry: string;
  mfd?: string | null;
};

function yymmdd(value: string, name: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${name} must be YYYY-MM-DD`);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`${name} is not a valid calendar date`);
  }
  return `${String(year % 100).padStart(2, '0')}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`;
}

function variable(value: string, name: string, max: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > max || /[\x00-\x1f\x7f]/.test(normalized)) {
    throw new Error(`${name} must contain 1-${max} printable characters`);
  }
  return normalized;
}

export function buildUniversalGs1(input: UniversalGs1Input): string {
  const gtin = validateGTIN(input.gtin);
  if (!gtin.valid || !gtin.normalized) throw new Error(gtin.error || 'Invalid GTIN');
  const batch = variable(input.batch, 'Batch', 20);
  const serial = variable(input.serial, 'Serial', 20);
  const mfd = input.mfd ? yymmdd(input.mfd, 'Manufacturing date') : null;
  const expiry = yymmdd(input.expiry, 'Expiry date');
  if (input.mfd && input.mfd > input.expiry) throw new Error('Manufacturing date must not be after expiry');
  return `01${gtin.normalized}${mfd ? `11${mfd}` : ''}17${expiry}10${batch}${GS}21${serial}`;
}

export function buildSsccElementString(sscc: string): string {
  if (!/^\d{18}$/.test(sscc)) throw new Error('SSCC must contain exactly 18 digits');
  let sum = 0;
  for (let i = 16; i >= 0; i--) sum += Number(sscc[i]) * ((16 - i) % 2 === 0 ? 3 : 1);
  if ((10 - (sum % 10)) % 10 !== Number(sscc[17])) throw new Error('SSCC check digit is invalid');
  return `00${sscc}`;
}

export type ImportedSerial = { serial: string; row: number };
export function parseExternalSerialRows(rows: Array<Record<string, unknown>>): ImportedSerial[] {
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const serial = String(row.serial ?? row.Serial ?? row.SERIAL ?? '').trim();
    const normalized = variable(serial, `Serial on row ${index + 2}`, 20);
    const key = normalized.toUpperCase();
    if (seen.has(key)) throw new Error(`Duplicate serial ${normalized} on row ${index + 2}`);
    seen.add(key);
    return { serial: normalized, row: index + 2 };
  });
}
