import { describe, expect, it } from 'vitest';
import { isEveryPalletHierarchyComplete, isShipmentHierarchyComplete, receivingEvent, shippingEvent } from './shipment';

describe('shipment traceability', () => {
  it('rejects partial hierarchy before dispatch', () => {
    expect(isShipmentHierarchyComplete({ pallets: 1, cartons: 0, boxes: 0, units: 0 })).toBe(false);
    expect(isShipmentHierarchyComplete({ pallets: 1, cartons: 2, boxes: 4, units: 12 })).toBe(true);
  });

  it('creates shipment and receiving events with request correlation and SSCC identity', () => {
    const input = { eventTime: '2026-12-26T10:00:00.000Z', shipmentNumber: 'S-1', requestId: 'R-1', companyId: 'C-1', palletSsccs: ['100000000000000018'], destinationName: 'Warehouse', destinationGln: '1234567890128' };
    const dispatched = shippingEvent(input);
    const received = receivingEvent(input);
    expect(dispatched.bizStep).toBe('urn:epcglobal:cbv:bizstep:shipping');
    expect(dispatched.epcList).toEqual(['https://id.gs1.org/00/100000000000000018']);
    expect(dispatched['rxtrace:requestId']).toBe('R-1');
    expect(received.bizStep).toBe('urn:epcglobal:cbv:bizstep:receiving');
  });

  it('requires every selected pallet to have a complete hierarchy', () => {
    expect(isEveryPalletHierarchyComplete(new Map([
      ['full', { cartons: 1, boxes: 1, units: 1 }],
      ['empty', { cartons: 0, boxes: 0, units: 0 }],
    ]))).toBe(false);
    expect(isEveryPalletHierarchyComplete(new Map([
      ['full', { cartons: 1, boxes: 1, units: 1 }],
    ]))).toBe(true);
  });

  it('rejects invalid pallet SSCCs', () => {
    expect(() => shippingEvent({ eventTime: '2026-12-26T10:00:00Z', shipmentNumber: 'S', requestId: 'R', companyId: 'C', palletSsccs: ['bad'], destinationName: 'Warehouse' })).toThrow('valid 18-digit');
  });
});
