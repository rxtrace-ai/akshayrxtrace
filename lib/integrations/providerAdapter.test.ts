import { describe, expect, it } from 'vitest';
import { TrustTagsAdapter } from './providerAdapter';

describe('TrustTags adapter', () => {
  it('keeps provider calls disabled and returns a request-correlated approval status', async () => {
    const result = await new TrustTagsAdapter().receiveSerials({
      requestId: 'request-123', companyId: 'company-1', productId: 'sku-1', batch: 'B-1', gtin: '09506000134352', quantity: 10, environment: 'sandbox',
    });
    expect(result.provider).toBe('trusttags');
    expect(result.requestId).toBe('request-123');
    expect(result.status).toBe('not_connected');
    expect(result.errors[0]).toContain('Awaiting provider API approval');
    expect(result.data).toBeUndefined();
  });
});
