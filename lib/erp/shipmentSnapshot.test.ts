import { describe, expect, it } from 'vitest';
import { indexShipmentUnitSnapshots, shipmentEvidenceForUnit } from './shipmentSnapshot';

const snapshot = (unitIds: string[]) => ({
  pallets: [{ cartons: [{ boxes: [{ unitIds }] }] }],
});

describe('immutable shipment unit snapshots', () => {
  it('does not assign newly imported units to a released pallet shipment snapshot', () => {
    const index = indexShipmentUnitSnapshots([
      { id: 'shipment-old', status: 'received', content_snapshot: snapshot(['old-unit']) },
    ]);

    expect(shipmentEvidenceForUnit(index, 'old-unit')).toEqual([
      { shipmentId: 'shipment-old', status: 'received' },
    ]);
    expect(shipmentEvidenceForUnit(index, 'new-unit')).toEqual([]);
  });

  it('marks only the exact units included in a partial shipment snapshot', () => {
    const index = indexShipmentUnitSnapshots([
      { id: 'shipment-partial', status: 'dispatched', content_snapshot: snapshot(['unit-1', 'unit-2']) },
    ]);

    expect(shipmentEvidenceForUnit(index, 'unit-1')).toHaveLength(1);
    expect(shipmentEvidenceForUnit(index, 'unit-2')).toHaveLength(1);
    expect(shipmentEvidenceForUnit(index, 'unit-3')).toEqual([]);
  });

  it('combines exact evidence and statuses across multiple shipment snapshots', () => {
    const index = indexShipmentUnitSnapshots([
      { id: 'shipment-a', status: 'received', content_snapshot: snapshot(['unit-1', 'unit-2']) },
      { id: 'shipment-b', status: 'dispatched', content_snapshot: snapshot(['unit-3']) },
    ]);
    const evidence = ['unit-1', 'unit-2', 'unit-3'].flatMap((unitId) => shipmentEvidenceForUnit(index, unitId));

    expect(evidence).toEqual([
      { shipmentId: 'shipment-a', status: 'received' },
      { shipmentId: 'shipment-a', status: 'received' },
      { shipmentId: 'shipment-b', status: 'dispatched' },
    ]);
    expect(shipmentEvidenceForUnit(index, 'unit-4')).toEqual([]);
  });

  it('ignores malformed snapshot branches and non-string unit IDs', () => {
    const index = indexShipmentUnitSnapshots([
      { id: 'malformed', status: 'draft', content_snapshot: { pallets: [{ cartons: 'invalid' }] } },
      { id: 'also-malformed', status: 'draft', content_snapshot: snapshot(['valid', 42 as unknown as string]) },
    ]);

    expect([...index.keys()]).toEqual(['valid']);
  });
});
