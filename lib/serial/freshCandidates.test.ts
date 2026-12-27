import { describe, expect, it, vi } from 'vitest';
import { createFreshSerialCandidates } from './freshCandidates';

describe('createFreshSerialCandidates', () => {
  it('discards collisions with existing serials and draws replacements', () => {
    const generate = vi.fn().mockReturnValueOnce('already-used').mockReturnValueOnce('fresh-a').mockReturnValueOnce('fresh-b');
    expect(createFreshSerialCandidates(2, generate, new Set(['already-used']))).toEqual(['fresh-a', 'fresh-b']);
  });

  it('builds a new candidate array for every retry', () => {
    const generate = vi.fn().mockReturnValueOnce('old-a').mockReturnValueOnce('old-b').mockReturnValueOnce('new-a').mockReturnValueOnce('new-b');
    const firstAttempt = createFreshSerialCandidates(2, generate);
    const retryAttempt = createFreshSerialCandidates(2, generate, new Set(firstAttempt));
    expect(retryAttempt).toEqual(['new-a', 'new-b']);
    expect(retryAttempt).not.toBe(firstAttempt);
  });
});
