import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function encryptionKey(): Buffer {
  const value = process.env.INTEGRATION_CREDENTIALS_KEY;
  if (!value) throw new Error('INTEGRATION_CREDENTIALS_KEY is not configured');
  const key = /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('INTEGRATION_CREDENTIALS_KEY must decode to 32 bytes');
  return key;
}

export function encryptIntegrationSecret(secret: string): string {
  if (!secret.trim()) throw new Error('Credential cannot be empty');
  if (secret.length > 10000) throw new Error('Credential is too long');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptIntegrationSecret(ciphertext: string): string {
  const [version, ivValue, tagValue, encryptedValue] = ciphertext.split('.');
  if (version !== 'v1' || !ivValue || !tagValue || !encryptedValue) throw new Error('Unsupported credential ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivValue, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedValue, 'base64url')), decipher.final()]).toString('utf8');
}
