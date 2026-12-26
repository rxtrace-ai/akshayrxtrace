import { describe, expect, it, vi } from 'vitest';
import { clearUnitGenerationAttempt, createUnitGenerationAttempt, markUnitGenerationAttemptUncertain, readUnitGenerationAttempt } from './browserAttempt';

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

describe('unit generation browser attempt', () => {
  it('preserves a genuinely uncertain request for same-ID recovery across refresh', () => {
    const storage = memoryStorage();
    const newId = vi.fn().mockReturnValueOnce('request-1').mockReturnValueOnce('request-2');
    const first = createUnitGenerationAttempt(storage, { quantity: 1, compliance_profile: 'universal' }, newId);
    expect(first.requestId).toBe('request-1');
    expect(JSON.parse(first.body).request_id).toBe('request-1');
    expect(readUnitGenerationAttempt(storage)).toEqual(first);
    const retry = markUnitGenerationAttemptUncertain(storage, first);
    expect(readUnitGenerationAttempt(storage)).toEqual(retry);
    expect(newId).toHaveBeenCalledTimes(1);
    clearUnitGenerationAttempt(storage);
    const next = createUnitGenerationAttempt(storage, { quantity: 2, compliance_profile: 'kenya' }, newId);
    expect(next.requestId).toBe('request-2');
  });
  it('creates a new request ID after a failed attempt is cleared', () => {
    const storage = memoryStorage();
    const newId = vi.fn().mockReturnValueOnce('failed-id').mockReturnValueOnce('fresh-id');
    const failed = createUnitGenerationAttempt(storage, { quantity: 1 }, newId);
    clearUnitGenerationAttempt(storage);
    const next = createUnitGenerationAttempt(storage, { quantity: 2 }, newId);
    expect(failed.requestId).toBe('failed-id');
    expect(next.requestId).toBe('fresh-id');
    expect(JSON.parse(next.body).quantity).toBe(2);
  });
});
