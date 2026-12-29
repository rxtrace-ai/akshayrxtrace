import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context } from '@/lib/phase1/auth';
import { encryptIntegrationSecret } from '@/lib/integrations/credentialVault';
import { KENYA_DEFAULT_PROFILE } from '@/lib/compliance/kenya';
import { KENYA_ADAPTER } from '@/lib/regulatory/adapters';

export const runtime = 'nodejs';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return NextResponse.json({ error: 'Company Admin permission is required to view regulatory configuration.' }, { status: 403 });
  const admin = getSupabaseAdmin();
  const [profiles, integrations, adapterProfiles] = await Promise.all([
    admin.from('company_compliance_profiles').select('id,country_code,profile_key,enabled,config,updated_at').eq('company_id', context.companyId).order('country_code'),
    admin.from('regulatory_integrations').select('id,provider_key,country_code,mode,enabled,protocol_confirmed,connection_status,connection_checked_at,updated_at,credential_ciphertext').eq('company_id', context.companyId),
    admin.from('regulatory_adapter_profiles').select('id,country_code,profile_key,adapter_version,enabled,configuration,created_at').eq('company_id', context.companyId).eq('country_code', 'KE').order('created_at', { ascending: false }).limit(50),
  ]);
  if (profiles.error || integrations.error || adapterProfiles.error) return NextResponse.json({ error: 'Unable to load regulatory configuration' }, { status: 500 });
  const { data: lastSubmission } = await admin.from('regulatory_transactions').select('status,submitted_at,request_id').eq('company_id', context.companyId).eq('provider_key', 'trusttags').order('submitted_at', { ascending: false }).limit(1).maybeSingle();
  return NextResponse.json({ profiles: profiles.data, adapter_profiles: adapterProfiles.data, last_submission: lastSubmission, integrations: integrations.data.map(({ credential_ciphertext, ...row }) => ({ ...row, credential_configured: Boolean(credential_ciphertext) })) });
}

export async function PUT(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  if (!hasPermission(context, 'regulatory.manage')) return NextResponse.json({ error: 'Company Admin permission is required to change regulatory configuration.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const country = String(body?.country_code || '').toUpperCase();
  const provider = String(body?.provider_key || '').toLowerCase();
  if (!['KE'].includes(country) || !['trusttags'].includes(provider)) return NextResponse.json({ error: 'Unsupported country or provider' }, { status: 400 });
  const mode = body?.mode === 'production' ? 'production' : body?.mode === 'file_exchange' ? 'file_exchange' : 'sandbox';
  const endpointUrl = mode === 'file_exchange' || !body?.endpoint_url ? null : String(body.endpoint_url);
  if (endpointUrl) {
    try { const parsed = new URL(endpointUrl); if (parsed.protocol !== 'https:') throw new Error(); }
    catch { return NextResponse.json({ error: 'Endpoint must be a valid HTTPS URL' }, { status: 400 }); }
  }
  let credentialCiphertext: string | undefined;
  if (body?.credential && mode !== 'file_exchange') {
    try { credentialCiphertext = encryptIntegrationSecret(String(body.credential)); }
    catch { return NextResponse.json({ error: 'Unable to save integration settings right now.' }, { status: 503 }); }
  }
  const admin = getSupabaseAdmin();
  const configuration = {
    company_id: context.companyId, country_code: country, provider_key: provider, mode,
    enabled: Boolean(body?.enabled), endpoint_url: endpointUrl,
    protocol_confirmed: false, connection_status: mode === 'file_exchange' ? 'not_configured' : credentialCiphertext && endpointUrl ? 'configured' : 'not_connected',
    updated_by: context.userId, updated_at: new Date().toISOString(),
    ...(credentialCiphertext ? { credential_ciphertext: credentialCiphertext } : {}),
  };
  const { error } = await admin.from('regulatory_integrations').upsert(configuration, { onConflict: 'company_id,provider_key' });
  if (error) return NextResponse.json({ error: 'Unable to save regulatory configuration' }, { status: 500 });
  const profile = { company_id: context.companyId, country_code: country, profile_key: KENYA_DEFAULT_PROFILE.profileId, enabled: Boolean(body?.profile_enabled ?? body?.enabled), config: { ...KENYA_DEFAULT_PROFILE, identifiers: body?.profile?.identifiers || {}, fields: body?.profile?.fields || KENYA_DEFAULT_PROFILE.fields }, updated_by: context.userId, updated_at: new Date().toISOString() };
  const { error: profileError } = await admin.from('company_compliance_profiles').upsert(profile, { onConflict: 'company_id,country_code,profile_key' });
  if (profileError) return NextResponse.json({ error: 'Integration saved; compliance profile update failed' }, { status: 500 });
  const adapterProfileVersion = `${KENYA_ADAPTER.adapterVersion}+cfg.${Date.now()}`;
  const { error: adapterProfileError } = await admin.from('regulatory_adapter_profiles').insert({ company_id: context.companyId, country_code: 'KE', profile_key: KENYA_ADAPTER.profileKey, adapter_version: adapterProfileVersion, enabled: profile.enabled, configuration: profile.config, created_by: context.userId, updated_by: context.userId }).select('id').single();
  if (adapterProfileError) return NextResponse.json({ error: 'Compliance profile saved; versioned adapter profile could not be recorded.' }, { status: 500 });
  return NextResponse.json({ ok: true, adapter_profile_version: adapterProfileVersion, credential_configured: Boolean(credentialCiphertext), live_submission: false, message: 'Saved. TrustTags connection testing and live submission remain disabled until the vendor API contract and sandbox are verified.' });
}
