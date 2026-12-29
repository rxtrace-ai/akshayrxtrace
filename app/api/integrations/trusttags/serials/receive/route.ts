import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';
import { TrustTagsAdapter, type ProviderEnvironment } from '@/lib/integrations/providerAdapter';
import { isValidGTIN } from '@/lib/gs1/gtin';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return permissionError('FORBIDDEN', 'Only a Company Admin can manage TrustTags serial receipts.', 403, req);
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, errors: ['Invalid JSON body'] }, { status: 400 }); }
  const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
  const productId = String(body?.product_id || '').trim();
  const batch = String(body?.batch || '').trim();
  const gtin = String(body?.gtin || '').trim();
  const environment: ProviderEnvironment = body?.environment === 'production' ? 'production' : 'sandbox';
  const quantity = body?.quantity == null ? undefined : Number(body.quantity);
  if (!requestId || requestId.length > 120 || !productId || !batch || !gtin || !isValidGTIN(gtin) || (quantity !== undefined && (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000))) {
    return NextResponse.json({ success: false, requestId: requestId || null, status: 'validation_error', errors: ['Valid request ID, product, linked batch, GTIN and optional quantity are required'] }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  const { data: sku, error: skuError } = await admin.from('unit_sku_master').select('id,sku_code,gtin,batch').eq('id', productId).eq('company_id', context.companyId).is('deleted_at', null).maybeSingle();
  if (skuError || !sku || sku.batch !== batch || sku.gtin !== gtin) return NextResponse.json({ success: false, requestId, status: 'validation_error', errors: ['Selected product, batch and GTIN do not match the company SKU Master'] }, { status: 422 });

  const payload = { product_id: sku.id, sku_code: sku.sku_code, batch, gtin, quantity: quantity ?? null, environment };
  const requestHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const { data: existing, error: existingError } = await admin.from('regulatory_transactions').select('*').eq('company_id', context.companyId).eq('provider_key', 'trusttags').eq('request_id', requestId).maybeSingle();
  if (existingError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to check receipt request history'] }, { status: 500 });
  if (existing) {
    if (existing.request_hash !== requestHash) return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Request ID was already used with different receipt details'] }, { status: 409 });
    return NextResponse.json({ success: true, requestId, status: existing.status, data: existing.response_payload, duplicate: true, errors: existing.error_messages || [] });
  }

  const { data: integration, error: integrationError } = await admin.from('regulatory_integrations').select('enabled,mode').eq('company_id', context.companyId).eq('provider_key', 'trusttags').maybeSingle();
  if (integrationError) return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to check provider configuration'] }, { status: 500 });
  const enabled = Boolean(integration?.enabled) && ['sandbox', 'production'].includes(integration?.mode);
  const configuredEnvironment = integration?.mode === 'production' ? 'production' : 'sandbox';
  const result = enabled && configuredEnvironment === environment
    ? await new TrustTagsAdapter().receiveSerials({ requestId, companyId: context.companyId, productId, batch, gtin, quantity, environment })
    : { provider: 'trusttags', environment, requestId, status: 'not_connected' as const, receivedAt: new Date().toISOString(), errors: ['Awaiting provider API approval. Enable a matching server-side integration profile, or use CSV import.'] };
  const row = {
    company_id: context.companyId, provider_key: 'trusttags', request_id: requestId, request_hash: requestHash,
    submission_type: 'serial_receive', product_batch_id: productId, request_payload: payload,
    response_payload: result, status: 'not_connected', warning_messages: result.errors, error_messages: [],
    attempt_count: 1, submitted_by: context.userId, last_attempt_at: result.receivedAt,
  };
  const { error: insertError } = await admin.from('regulatory_transactions').insert(row);
  if (insertError) {
    if (insertError.code === '23505') {
      const { data: replay } = await admin.from('regulatory_transactions').select('*').eq('company_id', context.companyId).eq('provider_key', 'trusttags').eq('request_id', requestId).maybeSingle();
      if (replay?.request_hash === requestHash) return NextResponse.json({ success: true, requestId, status: replay.status, data: replay.response_payload, duplicate: true, errors: replay.error_messages || [] });
      return NextResponse.json({ success: false, requestId, status: 'conflict', errors: ['Receipt request ID was concurrently used with different details'] }, { status: 409 });
    }
    return NextResponse.json({ success: false, requestId, status: 'error', errors: ['Unable to record receipt request'] }, { status: 500 });
  }
  return NextResponse.json({ success: true, requestId, status: result.status, data: result, errors: result.errors }, { status: 202 });
}
