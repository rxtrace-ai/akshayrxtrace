export const PRINT_LEVELS = ['unit', 'box', 'carton', 'pallet'] as const;
export type PrintLevel = typeof PRINT_LEVELS[number];

export type PrintBatchOption = {
  companyId: string;
  skuCode: string;
  batch: string;
  availableByLevel: Record<PrintLevel, number>;
};

export function filterBatchesBySku<T extends { skuCode: string }>(batches: T[], skuCode: string) {
  return batches.filter((item) => item.skuCode.trim().toUpperCase() === skuCode.trim().toUpperCase());
}

export function validatePrintSelection(input: { companyId: string; skuCode: string; batch: string; level: string; quantity: number; batches: PrintBatchOption[] }) {
  if (!PRINT_LEVELS.includes(input.level as PrintLevel)) return { ok: false as const, error: 'Invalid packaging level' };
  const batch = input.batches.find((item) => item.companyId === input.companyId && item.skuCode.toUpperCase() === input.skuCode.trim().toUpperCase() && item.batch.toUpperCase() === input.batch.trim().toUpperCase());
  if (!batch) return { ok: false as const, error: 'Selected batch does not belong to this SKU' };
  const available = batch.availableByLevel[input.level as PrintLevel];
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > available) return { ok: false as const, error: `Choose a quantity from 1 to ${available} accepted labels` };
  return { ok: true as const, batch, available };
}

export function createPrintManifestSelection(input: { skuCode: string; batch: string; level: PrintLevel; quantity: number; generationBatchIds: string[] }) {
  return {
    sku_code_snapshot: input.skuCode.trim().toUpperCase(),
    product_batch_snapshot: input.batch.trim(),
    packaging_level: input.level,
    item_count: input.quantity,
    generation_batch_ids: [...new Set(input.generationBatchIds)],
  };
}

export function createReprintLabel<T extends { serial: string; payload: string }>(existing: T) {
  return { ...existing, serial: existing.serial, payload: existing.payload };
}

export function validateGeneratedLabel(input: { level: string; payload: string; serial: string }) {
  const payload = input.payload || '';
  if (input.level === 'unit') {
    const normalized = payload.replace(/[()]/g, '');
    let cursor = 0;
    const take = (ai: string, length: number) => { if (normalized.slice(cursor,cursor+2) !== ai) return ''; cursor += 2; const value=normalized.slice(cursor,cursor+length); cursor += length; return value; };
    const gtin = take('01',14);
    if (!/^\d{14}$/.test(gtin)) return { ok:false as const, error:'Unit label requires GS1 AI (01) with a 14-digit GTIN' };
    if (normalized.slice(cursor,cursor+2) === '11') take('11',6);
    const expiry = take('17',6);
    const lotAi = normalized.slice(cursor,cursor+2) === '10';
    if (lotAi) cursor += 2;
    if (!/^\d{6}$/.test(expiry) || !lotAi) return { ok:false as const, error:'Unit label requires GS1 AIs (17) expiry and (10) batch' };
    const separator = normalized.indexOf('\u001d',cursor);
    if (separator < 0) return { ok:false as const, error:'Unit AI (10) must be terminated before AI (21)' };
    const batch = normalized.slice(cursor,separator); cursor = separator + 1;
    const serialAi = normalized.slice(cursor,cursor+2) === '21';
    if (serialAi) cursor += 2;
    const serialEnd = normalized.indexOf('\u001d',cursor);
    const valueEnd = serialEnd < 0 ? normalized.length : serialEnd;
    const serial = normalized.slice(cursor,valueEnd).replace(/(?:91|92).*$/,'');
    if (!batch || !serialAi || serial !== input.serial) return { ok:false as const, error:'Unit label AI (21) must match its existing serial and AI (10) batch must be present' };
    return { ok: true as const, codeType: 'DATAMATRIX' as const };
  }
  const hasAi = payload.startsWith('(00)') || payload.startsWith('00');
  const digits = payload.replace(/^\(00\)/, '').replace(/^00(?=\d{18}$)/, '');
  if (!hasAi || !/^\d{18}$/.test(digits) || input.serial !== digits) return { ok: false as const, error: 'SSCC label requires its existing 18-digit SSCC and AI (00)' };
  return { ok: true as const, codeType: 'GS1_128' as const };
}

export function filterAcceptedUnitLabels<T extends { id:string }>(items:T[], dispositions:Array<{ label_unit_id:string; disposition:string }>) {
  const latest = new Map<string,string>();
  for (const disposition of dispositions) if (!latest.has(disposition.label_unit_id)) latest.set(disposition.label_unit_id,disposition.disposition);
  const excluded = new Set(['damaged','rejected','voided']);
  return items.filter((item)=>!excluded.has(latest.get(item.id) || ''));
}
