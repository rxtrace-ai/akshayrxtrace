import { describe, expect, it, vi } from 'vitest';
import { clearSsccGenerationAttempt, createSsccGenerationAttempt, markSsccGenerationAttemptUncertain, readSsccGenerationAttempt } from './ssccAttempt';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('SSCC generation browser attempt', () => {
  it('keeps a lost-response request ID and body stable across refresh and retry', () => {
    const storage = memoryStorage();
    const newId = vi.fn().mockReturnValueOnce('sscc-request-a').mockReturnValueOnce('sscc-request-b');
    const body = { number_of_pallets: 1, generate_box: true, generate_carton: true, generate_pallet: true };
    const first = createSsccGenerationAttempt(storage, body, newId);
    const uncertain = markSsccGenerationAttemptUncertain(storage, first);
    expect(readSsccGenerationAttempt(storage)).toEqual(uncertain);
    expect(JSON.parse(uncertain.body)).toEqual(body);
    expect(newId).toHaveBeenCalledTimes(1);
    clearSsccGenerationAttempt(storage);
    expect(createSsccGenerationAttempt(storage, { ...body, number_of_pallets: 2 }, newId).requestId).toBe('sscc-request-b');
  });

  it('rejects malformed saved attempts', () => {
    const storage = memoryStorage();
    storage.setItem('rxtrace:sscc-generation:pending:v1', JSON.stringify({ requestId: 'x', body: '{', createdAt: 'now' }));
    expect(readSsccGenerationAttempt(storage)).toBeNull();
  });
});
