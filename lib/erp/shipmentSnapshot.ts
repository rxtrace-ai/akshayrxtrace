export type ShipmentSnapshot = {
  id: string;
  status: string;
  content_snapshot: unknown;
};

export type ShipmentUnitEvidence = {
  shipmentId: string;
  status: string;
};

/** Index only unit IDs explicitly captured by a shipment's immutable snapshot. */
export function indexShipmentUnitSnapshots(shipments: ShipmentSnapshot[]) {
  const byUnit = new Map<string, Map<string, string>>();

  for (const shipment of shipments) {
    const snapshot = shipment.content_snapshot;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) continue;
    const pallets = (snapshot as Record<string, unknown>).pallets;
    if (!Array.isArray(pallets)) continue;

    for (const pallet of pallets) {
      if (!pallet || typeof pallet !== 'object' || Array.isArray(pallet)) continue;
      const cartons = (pallet as Record<string, unknown>).cartons;
      if (!Array.isArray(cartons)) continue;

      for (const carton of cartons) {
        if (!carton || typeof carton !== 'object' || Array.isArray(carton)) continue;
        const boxes = (carton as Record<string, unknown>).boxes;
        if (!Array.isArray(boxes)) continue;

        for (const box of boxes) {
          if (!box || typeof box !== 'object' || Array.isArray(box)) continue;
          const unitIds = (box as Record<string, unknown>).unitIds;
          if (!Array.isArray(unitIds)) continue;

          for (const value of unitIds) {
            if (typeof value !== 'string' || !value) continue;
            const matches = byUnit.get(value) || new Map<string, string>();
            matches.set(shipment.id, shipment.status);
            byUnit.set(value, matches);
          }
        }
      }
    }
  }

  return byUnit;
}

export function shipmentEvidenceForUnit(
  index: Map<string, Map<string, string>>,
  unitId: string,
): ShipmentUnitEvidence[] {
  return [...(index.get(unitId) || new Map<string, string>())]
    .map(([shipmentId, status]) => ({ shipmentId, status }));
}
