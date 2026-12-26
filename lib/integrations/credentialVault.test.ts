import { afterEach, describe, expect, it } from 'vitest';
import { decryptIntegrationSecret, encryptIntegrationSecret } from '@/lib/integrations/credentialVault';

const originalKey = process.env.INTEGRATION_CREDENTIALS_KEY;
afterEach(() => {
  if (originalKey === undefined) delete process.env.INTEGRATION_CREDENTIALS_KEY;
  else process.env.INTEGRATION_CREDENTIALS_KEY = originalKey;
});

describe('integration credential vault', () => {
  it('encrypts credentials at rest and decrypts only on the server', () => {
    process.env.INTEGRATION_CREDENTIALS_KEY = Buffer.alloc(32, 7).toString('base64');
    const secret = 'vendor-secret-token';
    const ciphertext = encryptIntegrationSecret(secret);
    expect(ciphertext).not.toContain(secret);
    expect(decryptIntegrationSecret(ciphertext)).toBe(secret);
  });
  it('rejects missing or invalid encryption keys', () => {
    process.env.INTEGRATION_CREDENTIALS_KEY = Buffer.alloc(12).toString('base64');
    expect(() => encryptIntegrationSecret('secret')).toThrow(/32 bytes/);
  });
});
