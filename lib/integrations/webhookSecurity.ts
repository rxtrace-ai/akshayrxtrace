import { createHmac,timingSafeEqual } from 'node:crypto';

export type WebhookVerification = { valid:true } | { valid:false; reason:'signature_required'|'timestamp_invalid'|'expired'|'signature_invalid' };

export function verifyIntegrationWebhookSignature(secret:string,body:string,timestamp:string,signature:string,now=Date.now()):WebhookVerification {
  if(!secret || !signature) return {valid:false,reason:'signature_required'};
  if(!/^\d{10,13}$/.test(timestamp)) return {valid:false,reason:'timestamp_invalid'};
  const timestampMs=Number(timestamp)<1e12?Number(timestamp)*1000:Number(timestamp);
  if(Math.abs(now-timestampMs)>5*60*1000) return {valid:false,reason:'expired'};
  const expected=createHmac('sha256',secret).update(`${timestamp}.${body}`).digest();
  const suppliedHex=signature.replace(/^sha256=/i,'').toLowerCase();
  if(!/^[0-9a-f]{64}$/.test(suppliedHex)) return {valid:false,reason:'signature_invalid'};
  const supplied=Buffer.from(suppliedHex,'hex');
  return timingSafeEqual(expected,supplied)?{valid:true}:{valid:false,reason:'signature_invalid'};
}

export function extractWebhookSigningSecret(credentialValue:string):string {
  try {
    const parsed=JSON.parse(credentialValue) as Record<string,unknown>;
    const candidate=parsed.webhook_secret??parsed.signing_secret??parsed.secret??parsed.api_key;
    return typeof candidate==='string'?candidate:'';
  } catch { return credentialValue; }
}
