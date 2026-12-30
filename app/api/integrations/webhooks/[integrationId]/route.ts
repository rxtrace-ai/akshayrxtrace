import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { decryptIntegrationSecret } from '@/lib/integrations/credentialVault';
import { extractWebhookSigningSecret, verifyIntegrationWebhookSignature } from '@/lib/integrations/webhookSecurity';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ integrationId: string }> };

async function readLimitedBody(request:Request):Promise<{body?:string;reason?:'too_large'|'timeout'}>{
  const declared=Number(request.headers.get('content-length')||0);
  if(declared>1_000_000)return {reason:'too_large'};
  const reader=request.body?.getReader();
  if(!reader)return {body:''};
  const read=async()=>{
    const chunks:Uint8Array[]=[];let size=0;
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>1_000_000){await reader.cancel();return {reason:'too_large' as const};}
      chunks.push(value);
    }
    const merged=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){merged.set(chunk,offset);offset+=chunk.byteLength;}
    return {body:new TextDecoder().decode(merged)};
  };
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([read(),new Promise<{reason:'timeout'}>((resolve)=>{timer=setTimeout(()=>{void reader.cancel();resolve({reason:'timeout'});},5000);})]);
  }finally{if(timer)clearTimeout(timer);}
}

export async function POST(request: Request, route: RouteContext) {
  const { integrationId } = await route.params;
  const requestId = request.headers.get('x-request-id')?.trim() || crypto.randomUUID();
  const eventId = request.headers.get('x-webhook-event-id')?.trim() || request.headers.get('x-event-id')?.trim();
  const timestamp = request.headers.get('x-webhook-timestamp')?.trim() || '';
  const signatureValue = request.headers.get('x-webhook-signature')?.trim() || '';
  if (!eventId || eventId.length > 128 || !/^\d{10,13}$/.test(timestamp) || !signatureValue) return Response.json({ error:{code:'WEBHOOK_SIGNATURE_REQUIRED',message:'Webhook signature and timestamp are required.',request_id:requestId} },{status:401});
  const { data: integration,error } = await getSupabaseAdmin().from('company_integrations').select('id,company_id,provider_key,webhook_enabled,status,rate_limit').eq('id',integrationId).maybeSingle();
  if (error || !integration || !integration.webhook_enabled || integration.status === 'disabled') return Response.json({ error:{code:'WEBHOOK_UNAVAILABLE',message:'Webhook endpoint is not enabled.',request_id:requestId} },{status:404});
  const configuredLimit=Number(integration.rate_limit?.webhook_per_minute);
  const rateLimit=Number.isInteger(configuredLimit)?Math.max(1,Math.min(1000,configuredLimit)):120;
  const rateResult=await getSupabaseAdmin().rpc('phase51_consume_webhook_rate_limit',{p_company_id:integration.company_id,p_integration_id:integration.id,p_now:new Date().toISOString(),p_limit:rateLimit});
  if(rateResult.error) return Response.json({error:{code:'WEBHOOK_UNAVAILABLE',message:'Webhook protection is temporarily unavailable.',request_id:requestId}},{status:503});
  if(rateResult.data!==true) return Response.json({error:{code:'WEBHOOK_RATE_LIMITED',message:'Too many webhook requests. Try again shortly.',request_id:requestId}},{status:429});
  const { data: credential,error: credentialError } = await getSupabaseAdmin().from('integration_credentials').select('encrypted_payload').eq('company_id',integration.company_id).eq('integration_id',integrationId).maybeSingle();
  if (credentialError || !credential?.encrypted_payload) return Response.json({ error:{code:'WEBHOOK_NOT_CONFIGURED',message:'Webhook signing credentials are not configured.',request_id:requestId} },{status:503});
  const bodyRead=await readLimitedBody(request);
  if(bodyRead.reason==='too_large')return Response.json({error:{code:'WEBHOOK_TOO_LARGE',message:'Webhook payload is too large.',request_id:requestId}},{status:413});
  if(bodyRead.reason==='timeout')return Response.json({error:{code:'WEBHOOK_TIMEOUT',message:'Webhook request took too long. Try again.',request_id:requestId}},{status:408});
  const body=bodyRead.body||'';
  let secret: string;
  try { secret = extractWebhookSigningSecret(decryptIntegrationSecret(credential.encrypted_payload)); } catch { return Response.json({ error:{code:'WEBHOOK_NOT_CONFIGURED',message:'Webhook signing credentials are not configured.',request_id:requestId} },{status:503}); }
  if (!secret) return Response.json({ error:{code:'WEBHOOK_NOT_CONFIGURED',message:'Webhook signing credentials are not configured.',request_id:requestId} },{status:503});
  const verification = verifyIntegrationWebhookSignature(secret,body,timestamp,signatureValue);
  if (!verification.valid) return Response.json({ error:{code:verification.reason==='expired'?'WEBHOOK_EXPIRED':'WEBHOOK_SIGNATURE_INVALID',message:'Webhook signature could not be verified.',request_id:requestId} },{status:401});
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return Response.json({ error:{code:'WEBHOOK_BODY_INVALID',message:'Webhook body must be valid JSON.',request_id:requestId} },{status:400}); }
  const { error: insertError } = await getSupabaseAdmin().from('integration_webhook_events').insert({ company_id:integration.company_id,integration_id:integration.id,provider_event_id:eventId,replay_key:eventId,signature_valid:true,status:'received',payload:payload || {},error_code:'HANDLER_NOT_CONFIGURED' });
  if (insertError?.code === '23505') return Response.json({ error:{code:'WEBHOOK_REPLAY',message:'This webhook event has already been received.',request_id:requestId} },{status:409});
  if (insertError) return Response.json({ error:{code:'WEBHOOK_UNAVAILABLE',message:'Webhook could not be safely recorded.',request_id:requestId} },{status:503});
  return Response.json({ received:true,processed:false,request_id:requestId,message:'Signature verified and event recorded. Event processing waits for a verified provider handler.' },{status:202});
}
