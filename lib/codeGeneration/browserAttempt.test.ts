import { describe, expect, it, vi } from 'vitest';
import { clearUnitGenerationAttempt, createUnitGenerationAttempt, readUnitGenerationAttempt } from './browserAttempt';

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

describe('unit generation browser attempt', () => {
  it('persists the visible request ID and exact body across retries and page refresh', () => {
    const storage = memoryStorage();
    const newId = vi.fn().mockReturnValueOnce('request-1').mockReturnValueOnce('request-2');
    const first = createUnitGenerationAttempt(storage, { quantity: 1, compliance_profile: 'universal' }, newId);
    expect(first.requestId).toBe('request-1');
    expect(JSON.parse(first.body).request_id).toBe('request-1');
    expect(readUnitGenerationAttempt(storage)).toEqual(first);
    const retry = createUnitGenerationAttempt(storage, { quantity: 2, compliance_profile: 'kenya' }, newId);
    expect(retry).toEqual(first);
    expect(newId).toHaveBeenCalledTimes(1);
    clearUnitGenerationAttempt(storage);
    const next = createUnitGenerationAttempt(storage, { quantity: 2, compliance_profile: 'kenya' }, newId);
    expect(next.requestId).toBe('request-2');
  });
});
