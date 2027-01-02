export type UnitLabelDetails = {
  product?: string | null;
  gtin?: string | null;
  batch?: string | null;
  mfd?: string | null;
  expiry?: string | null;
  mrp?: string | number | null;
  serial?: string | null;
};

export function formatUnitLabelDetails(details: UnitLabelDetails): string {
  return [
    details.product || 'Unit label',
    `GTIN ${details.gtin || ''}`,
    `Batch ${details.batch || ''}  MFD ${details.mfd || ''}  Expiry ${details.expiry || ''}  MRP ${details.mrp ?? ''}`,
    `Serial ${details.serial || ''}`,
  ].join('\n');
}
