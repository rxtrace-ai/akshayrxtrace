import { createHmac } from 'node:crypto';
import { describe,expect,it } from 'vitest';
import { extractWebhookSigningSecret,verifyIntegrationWebhookSignature } from './webhookSecurity';

describe('integration webhook signature security',()=>{
  const now=Date.UTC(2027,0,1,12,0,0);
  const timestamp=String(Math.floor(now/1000));
  const body='{"event":"shipment.dispatched"}';
  const secret='webhook-signing-secret';
  const signature=`sha256=${createHmac('sha256',secret).update(`${timestamp}.${body}`).digest('hex')}`;

  it('accepts a valid, timestamped HMAC signature',()=>{
    expect(verifyIntegrationWebhookSignature(secret,body,timestamp,signature,now)).toEqual({valid:true});
  });
  it('rejects invalid signatures and replayed timestamps',()=>{
    expect(verifyIntegrationWebhookSignature(secret,body,timestamp,'sha256=bad',now)).toMatchObject({valid:false,reason:'signature_invalid'});
    expect(verifyIntegrationWebhookSignature(secret,body,String(Math.floor(now/1000)-400),signature,now)).toMatchObject({valid:false,reason:'expired'});
  });
  it('extracts only an explicit signing secret from structured credential payloads',()=>{
    expect(extractWebhookSigningSecret('{"webhook_secret":"sign-me","client_secret":"private"}')).toBe('sign-me');
  });
});
