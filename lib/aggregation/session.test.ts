import { describe, expect, it } from 'vitest';
import { mutationLevelForParent } from './session';

describe('aggregation session parent mapping', () => {
  it.each([
    ['box', 'unit'],
    ['carton', 'box'],
    ['pallet', 'carton'],
  ] as const)('maps a %s parent to its child mutation level', (parent, child) => {
    expect(mutationLevelForParent(parent)).toBe(child);
  });
});
