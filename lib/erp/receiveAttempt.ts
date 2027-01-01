export type ReceiveAttemptState = 'completed' | 'failed' | 'processing' | 'uncertain';

export function nextReceiveRequestId(pendingId: string | null, nextId: string) {
  return pendingId || nextId;
}

export function classifyReceiveAttempt(status: number, payload: any, parsed = true): ReceiveAttemptState {
  const errorCode = String(payload?.code || payload?.error?.code || '').toLowerCase();
  const errorMessage = String(payload?.message || payload?.error?.message || '').toLowerCase();
  if (status === 409 && (errorCode === 'import_in_progress' || errorMessage.includes('already processing'))) return 'processing';
  if (status >= 500 || status === 408 || status === 425 || status === 429) return 'uncertain';
  if (status >= 400) return 'failed';
  return parsed ? 'completed' : 'uncertain';
}

export function receiveErrorMessage(payload: any, fallback: string) {
  const candidates = [payload?.error?.message, payload?.error, payload?.message, payload?.errors?.[0]];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === 'object') {
      if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message.trim();
      if (typeof candidate.error === 'string' && candidate.error.trim()) return candidate.error.trim();
    }
  }
  return fallback;
}
