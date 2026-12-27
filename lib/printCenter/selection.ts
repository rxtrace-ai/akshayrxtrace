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
