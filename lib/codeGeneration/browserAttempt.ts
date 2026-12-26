export type UnitGenerationAttempt = { requestId: string; body: string; createdAt: string };

export const UNIT_GENERATION_ATTEMPT_KEY = 'rxtrace:unit-generation:pending:v1';

export function readUnitGenerationAttempt(storage: Pick<Storage, 'getItem'>): UnitGenerationAttempt | null {
  try {
    const value = storage.getItem(UNIT_GENERATION_ATTEMPT_KEY);
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (typeof parsed.requestId !== 'string' || !parsed.requestId || typeof parsed.body !== 'string' || !parsed.body || typeof parsed.createdAt !== 'string') return null;
    const body = JSON.parse(parsed.body);
    if (body.request_id !== parsed.requestId) return null;
    return parsed as UnitGenerationAttempt;
  } catch { return null; }
}

export function createUnitGenerationAttempt(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  body: Record<string, unknown>,
  newId: () => string
): UnitGenerationAttempt {
  const pending = readUnitGenerationAttempt(storage);
  if (pending) return pending;
  const requestId = newId();
  const attempt = { requestId, body: JSON.stringify({ ...body, request_id: requestId }), createdAt: new Date().toISOString() };
  storage.setItem(UNIT_GENERATION_ATTEMPT_KEY, JSON.stringify(attempt));
  return attempt;
}

export function clearUnitGenerationAttempt(storage: Pick<Storage, 'removeItem'>) {
  storage.removeItem(UNIT_GENERATION_ATTEMPT_KEY);
}
