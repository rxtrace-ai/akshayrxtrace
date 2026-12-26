export type PackagingLevel = 'unit' | 'box' | 'carton' | 'pallet';
export type ScanRecord = { code: string; level: PackagingLevel; batch?: string | null };

export function validateAggregationScans(parent: ScanRecord, children: ScanRecord[], expectedBatch?: string | null) {
  const errors: string[] = [];
  const allowed: Record<Exclude<PackagingLevel, 'unit'>, PackagingLevel> = {
    box: 'unit', carton: 'box', pallet: 'carton',
  };
  if (parent.level === 'unit') errors.push('A unit cannot be an aggregation parent');
  if (children.some((child) => child.level !== allowed[parent.level as Exclude<PackagingLevel, 'unit'>])) {
    errors.push(`A ${parent.level} can contain only ${parent.level === 'box' ? 'units' : parent.level === 'carton' ? 'boxes' : 'cartons'}`);
  }
  if (new Set(children.map((child) => child.code)).size !== children.length) errors.push('Duplicate child scan detected');
  if (children.some((child) => child.code === parent.code)) errors.push('Parent cannot be its own child');
  if (expectedBatch && children.some((child) => child.batch && child.batch !== expectedBatch)) errors.push('Wrong-batch child scan detected');
  if (!children.length) errors.push('At least one child scan is required');
  return errors;
}
