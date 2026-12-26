import { describe, expect, it } from 'vitest';
import { expectedChildLevel, isValidSscc, summarizeOfflineEvents, validateOfflineChild, type OfflineEvent, type OfflineSnapshot } from './packline';
import { applySyncOutcome, makeSyncBatches, syncRequestEvent } from './sync';

const snapshot: OfflineSnapshot = {
  company_id: 'company-a', user_id: 'user-a', cached_at: '2026-12-26T00:00:00.000Z', plants: [], skus: [{ id: 'sku-1', sku_code: 'SKU-1', sku_name: 'Product 1' }],
  unit_sku_master: [
    { id: 'master-1', sku_code: 'SKU-1', gtin: '09506000134352', batch: 'BATCH-1', expiry: '2027-12-31', mfd: null },
    { id: 'master-2', sku_code: 'SKU-1', gtin: '09506000134352', batch: 'BATCH-2', expiry: '2027-12-31', mfd: null },
  ],
  units: [{ serial: 'SERIAL-1', batch: 'BATCH-1', gtin: '09506000134352', sku_id: 'sku-1' }, { serial: 'SERIAL-2', batch: 'BATCH-2', gtin: '09506000134352', sku_id: 'sku-1' }, { serial: 'SERIAL-3', batch: 'BATCH-1', gtin: '09506000134352', sku_id: 'sku-1' }],
  boxes: [{ sscc: '000123456789012343' }], cartons: [{ sscc: '000123456789012350' }], pallets: [{ sscc: '000123456789012367' }],
  hierarchy: [{ parent_level: 'box', parent_code: '000123456789012343', child_level: 'unit', child_code: 'SERIAL-3' }],
};

function event(eventId: string, occurredAt: string, syncStatus: OfflineEvent['sync_status'] = 'pending'): OfflineEvent {
  return { event_id: eventId, company_id: 'company-a', user_id: 'user-a', device_id: 'device-a', local_session_id: 'local-session', type: 'aggregation_scan', entity_id: eventId,
    code: eventId, packaging_level: 'unit', sku_code: 'SKU-1', batch: 'BATCH-1', gtin: '09506000134352', plant_id: null,
    payload: { code: eventId, packaging_level: 'unit' }, occurred_at: occurredAt, sync_status: syncStatus, retry_count: 0,
    error_message: null, server_request_id: null, server_response: null };
}

describe('offline pack-line validation and synchronization', () => {
  it('uses cached unit, SKU, batch and GTIN data for offline validation', () => {
    expect(validateOfflineChild({ snapshot, parentLevel: 'box', code: 'SERIAL-1', expectedBatch: 'BATCH-1', expectedSkuCode: 'SKU-1', acceptedCodes: new Set(), pendingCodes: new Set() }))
      .toMatchObject({ ok: true, level: 'unit', batch: 'BATCH-1', gtin: '09506000134352' });
    expect(validateOfflineChild({ snapshot, parentLevel: 'box', code: 'SERIAL-2', expectedBatch: 'BATCH-1', acceptedCodes: new Set(), pendingCodes: new Set() }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('Wrong batch') });
    expect(validateOfflineChild({ snapshot, parentLevel: 'box', code: 'SERIAL-1', expectedSkuCode: 'SKU-OTHER', acceptedCodes: new Set(), pendingCodes: new Set() }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('Wrong product') });
  });

  it('rejects unknown, already aggregated and duplicate scans without blocking later input', () => {
    const args = { snapshot, parentLevel: 'box' as const, expectedBatch: null, acceptedCodes: new Set<string>(), pendingCodes: new Set<string>() };
    expect(validateOfflineChild({ ...args, code: 'UNKNOWN' }).ok).toBe(false);
    expect(validateOfflineChild({ ...args, code: 'SERIAL-3' }).reason).toContain('already aggregated');
    expect(validateOfflineChild({ ...args, code: 'SERIAL-1', pendingCodes: new Set(['SERIAL-1']) }).reason).toContain('already been scanned');
    expect(validateOfflineChild({ ...args, code: 'SERIAL-2' }).ok).toBe(true);
  });

  it('maps physical hierarchy levels and summarizes queue outcomes', () => {
    expect(expectedChildLevel('box')).toBe('unit');
    expect(expectedChildLevel('carton')).toBe('box');
    expect(expectedChildLevel('pallet')).toBe('carton');
    expect(expectedChildLevel('unit')).toBeNull();
    expect(isValidSscc('000123456789012343')).toBe(true);
    expect(isValidSscc('000123456789012344')).toBe(false);
    expect(summarizeOfflineEvents([event('a', '1'), event('b', '2', 'failed')])).toEqual({ pending: 1, synced: 0, failed: 1, conflict: 0 });
  });

  it('preserves event ordering and stable IDs through batches and retries', () => {
    const late = event('event-late', '2026-12-26T00:00:02.000Z');
    const early = event('event-early', '2026-12-26T00:00:01.000Z', 'failed');
    const batches = makeSyncBatches([late, early], 1);
    expect(batches.map((batch) => batch[0].event_id)).toEqual(['event-early', 'event-late']);
    expect(syncRequestEvent(early).event_id).toBe('event-early');
    expect(syncRequestEvent(early)).toEqual(syncRequestEvent(early));
  });

  it('only marks a server-confirmed event synced and keeps failure/conflict outcomes', () => {
    const pending = event('event-a', '2026-12-26T00:00:00.000Z');
    expect(applySyncOutcome(pending, { event_id: pending.event_id, status: 'synced', response: { accepted: true } }).sync_status).toBe('synced');
    expect(applySyncOutcome(pending, { event_id: pending.event_id, status: 'failed', error: 'temporary failure' }).sync_status).toBe('failed');
    expect(applySyncOutcome(pending, { event_id: pending.event_id, status: 'conflict', error: 'wrong tenant' }).sync_status).toBe('conflict');
  });
});
