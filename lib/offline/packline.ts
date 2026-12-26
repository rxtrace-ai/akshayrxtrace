import { validateGTIN } from '@/lib/gs1/gtin';

export type OfflineLevel = 'unit' | 'box' | 'carton' | 'pallet';
export type OfflineEventStatus = 'pending' | 'synced' | 'failed' | 'conflict';
export type OfflineEventType = 'aggregation_session_start' | 'aggregation_scan' | 'aggregation_session_complete' | 'shipment_transition';

export type OfflineSnapshot = {
  company_id: string;
  user_id: string;
  local_device_id?: string;
  plants: Array<{ id: string; plant_name?: string; name?: string }>;
  skus: Array<{ id: string; sku_code: string; sku_name: string }>;
  unit_sku_master: Array<{ id: string; sku_code: string; gtin: string | null; batch: string; expiry: string; mfd: string | null }>;
  units: Array<{ serial: string; batch: string; gtin: string; sku_id?: string | null }>;
  boxes: Array<{ sscc: string; sku_id?: string | null }>;
  cartons: Array<{ sscc: string; sku_id?: string | null }>;
  pallets: Array<{ sscc: string; sku_id?: string | null }>;
  hierarchy: Array<{ parent_level: OfflineLevel; parent_code: string; child_level: OfflineLevel; child_code: string }>;
  shipments?: Array<{ id: string; shipment_number: string; status: string; plant_id: string | null; destination_name: string }>;
  cached_at: string;
  truncated?: boolean;
  active_session?: OfflineSession | null;
};

export type OfflineEvent = {
  event_id: string;
  company_id: string;
  user_id: string;
  device_id: string | null;
  local_session_id: string | null;
  type: OfflineEventType;
  entity_id: string | null;
  code: string | null;
  packaging_level: OfflineLevel | null;
  sku_code: string | null;
  batch: string | null;
  gtin: string | null;
  plant_id: string | null;
  payload: Record<string, unknown>;
  occurred_at: string;
  sync_status: OfflineEventStatus;
  retry_count: number;
  error_message: string | null;
  server_request_id: string | null;
  server_response: unknown;
};

export type OfflineSession = {
  id: string;
  parent_level: 'box' | 'carton' | 'pallet';
  parent_code: string;
  expected_batch: string | null;
  expected_sku_code: string | null;
  expected_child_count: number | null;
  plant_id: string | null;
  status: 'open' | 'reconciled';
  created_at: string;
};

export function expectedChildLevel(parent: OfflineLevel): OfflineLevel | null {
  return parent === 'box' ? 'unit' : parent === 'carton' ? 'box' : parent === 'pallet' ? 'carton' : null;
}

export function isValidSscc(value: string) {
  if (!/^\d{18}$/.test(value)) return false;
  const body = value.slice(0, 17);
  const sum = [...body].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
  return String((10 - sum % 10) % 10) === value[17];
}

export function validateOfflineChild(opts: {
  snapshot: OfflineSnapshot;
  parentLevel: OfflineLevel;
  code: string;
  expectedBatch?: string | null;
  expectedSkuCode?: string | null;
  acceptedCodes: ReadonlySet<string>;
  pendingCodes: ReadonlySet<string>;
}) {
  const code = opts.code.trim();
  const expected = expectedChildLevel(opts.parentLevel);
  if (!code) return { ok: false as const, reason: 'Enter or scan a code.' };
  if (!expected) return { ok: false as const, reason: 'A unit cannot contain another code.' };
  if (opts.acceptedCodes.has(code) || opts.pendingCodes.has(code)) return { ok: false as const, reason: 'This code has already been scanned in this session.' };

  const table = expected === 'unit' ? opts.snapshot.units : expected === 'box' ? opts.snapshot.boxes : opts.snapshot.cartons;
  const known = table.some((item) => (expected === 'unit' ? (item as OfflineSnapshot['units'][number]).serial : (item as { sscc: string }).sscc) === code);
  if (!known) return { ok: false as const, reason: `This ${expected} code is not in the cached company data. It will not be queued.` };

  const alreadyParented = opts.snapshot.hierarchy.some((row) => row.child_level === expected && row.child_code === code);
  if (alreadyParented) return { ok: false as const, reason: 'This code is already aggregated. Check online before changing its parent.' };

  if (expected === 'unit') {
    const unit = opts.snapshot.units.find((item) => item.serial === code)!;
    if (opts.expectedBatch && unit.batch !== opts.expectedBatch) return { ok: false as const, reason: `Wrong batch. Expected ${opts.expectedBatch}; this unit belongs to ${unit.batch}.` };
    const skuCode = opts.snapshot.skus.find((sku) => sku.id === unit.sku_id)?.sku_code || null;
    if (opts.expectedSkuCode && skuCode !== opts.expectedSkuCode) return { ok: false as const, reason: `Wrong product. Expected ${opts.expectedSkuCode}; this unit belongs to ${skuCode || 'an unlinked SKU'}.` };
    if (unit.gtin) {
      const gtin = validateGTIN(unit.gtin);
      if (!gtin.valid) return { ok: false as const, reason: 'The cached unit GTIN is invalid. Refresh company data before syncing.' };
      const master = opts.snapshot.unit_sku_master.find((row) => row.batch === unit.batch && row.gtin === unit.gtin);
      if (!master) return { ok: false as const, reason: 'The cached unit is not linked to an active SKU and batch record.' };
    }
    return { ok: true as const, code, level: expected, batch: unit.batch, gtin: unit.gtin };
  }
  if (!isValidSscc(code)) return { ok: false as const, reason: 'SSCC must be 18 numeric digits with a valid GS1 check digit.' };
  if (opts.expectedSkuCode) {
    const packaging = expected === 'box' ? opts.snapshot.boxes.find((item) => item.sscc === code) : opts.snapshot.cartons.find((item) => item.sscc === code);
    const skuCode = opts.snapshot.skus.find((sku) => sku.id === packaging?.sku_id)?.sku_code || null;
    if (skuCode !== opts.expectedSkuCode) return { ok: false as const, reason: `Wrong product. Expected ${opts.expectedSkuCode}; this packaging code belongs to ${skuCode || 'an unlinked SKU'}.` };
  }
  return { ok: true as const, code, level: expected, batch: opts.expectedBatch || null, gtin: null };
}

export function summarizeOfflineEvents(events: OfflineEvent[]) {
  return events.reduce((counts, event) => {
    counts[event.sync_status] += 1;
    return counts;
  }, { pending: 0, synced: 0, failed: 0, conflict: 0 });
}
