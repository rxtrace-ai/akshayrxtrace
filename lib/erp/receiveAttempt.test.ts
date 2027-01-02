import { describe, expect, it } from 'vitest';
import { classifyReceiveAttempt, nextReceiveRequestId, receiveErrorMessage } from './receiveAttempt';

describe('TrustTags receipt attempt state', () => {
  it('distinguishes confirmed terminal failure, processing, and uncertain responses', () => {
    expect(classifyReceiveAttempt(400, { error: { code: 'INCOMPLETE_SKU_MASTER', message: 'MRP is missing' } })).toBe('failed');
    expect(classifyReceiveAttempt(422, { error: { code: 'UNIT_INSERT_REJECTED' }, quota_refunded: 2 })).toBe('failed');
    expect(classifyReceiveAttempt(409, { error: { code: 'IMPORT_IN_PROGRESS', message: 'Still processing' } })).toBe('processing');
    expect(classifyReceiveAttempt(503, { error: { message: 'Service unavailable' } })).toBe('uncertain');
    expect(classifyReceiveAttempt(200, null, false)).toBe('uncertain');
  });

  it('keeps the pending request ID for uncertain retries and allocates a new one after failure is confirmed', () => {
    const original = 'request-original';
    expect(nextReceiveRequestId(original, 'request-next')).toBe(original);
    // The UI clears pending state only after a terminal failure response.
    expect(nextReceiveRequestId(null, 'request-corrected')).toBe('request-corrected');
  });

  it('shows structured API error messages instead of [object Object]', () => {
    expect(receiveErrorMessage({ error: { code: 'MISSING_MRP', message: 'MRP is required' } }, 'fallback')).toBe('MRP is required');
    expect(receiveErrorMessage({ errors: [{ message: 'Batch does not match' }] }, 'fallback')).toBe('Batch does not match');
    expect(receiveErrorMessage({ error: { code: 'UNKNOWN' } }, 'fallback')).toBe('fallback');
  });
});
