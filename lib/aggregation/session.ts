export type AggregationParentLevel = 'box' | 'carton' | 'pallet';
export type AggregationMutationLevel = 'unit' | 'box' | 'carton';

export function mutationLevelForParent(parentLevel: AggregationParentLevel): AggregationMutationLevel {
  if (parentLevel === 'box') return 'unit';
  if (parentLevel === 'carton') return 'box';
  return 'carton';
}
