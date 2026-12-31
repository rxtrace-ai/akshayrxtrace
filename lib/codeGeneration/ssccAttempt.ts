export type SsccGenerationAttempt = {
  requestId: string;
  body: string;
  createdAt: string;
  outcome: 'pending' | 'uncertain';
};

export const SSCC_GENERATION_ATTEMPT_KEY = 'rxtrace:sscc-generation:pending:v1';

export function readSsccGenerationAttempt(storage: Pick<Storage, 'getItem'>): SsccGenerationAttempt | null {
  try {
    const value = storage.getItem(SSCC_GENERATION_ATTEMPT_KEY);
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (typeof parsed.requestId !== 'string' || !parsed.requestId || typeof parsed.body !== 'string' || !parsed.body || typeof parsed.createdAt !== 'string') return null;
    const body = JSON.parse(parsed.body);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return { requestId: parsed.requestId, body: parsed.body, createdAt: parsed.createdAt, outcome: parsed.outcome === 'uncertain' ? 'uncertain' : 'pending' };
  } catch { return null; }
}

export function createSsccGenerationAttempt(
  storage: Pick<Storage, 'setItem'>,
  body: Record<string, unknown>,
  newId: () => string,
): SsccGenerationAttempt {
  const attempt = { requestId: newId(), body: JSON.stringify(body), createdAt: new Date().toISOString(), outcome: 'pending' as const };
  storage.setItem(SSCC_GENERATION_ATTEMPT_KEY, JSON.stringify(attempt));
  return attempt;
}

export function markSsccGenerationAttemptUncertain(
  storage: Pick<Storage, 'setItem'>,
  attempt: SsccGenerationAttempt,
): SsccGenerationAttempt {
  const uncertain = { ...attempt, outcome: 'uncertain' as const };
  storage.setItem(SSCC_GENERATION_ATTEMPT_KEY, JSON.stringify(uncertain));
  return uncertain;
}

export function clearSsccGenerationAttempt(storage: Pick<Storage, 'removeItem'>) {
  storage.removeItem(SSCC_GENERATION_ATTEMPT_KEY);
}
