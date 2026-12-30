import { NextResponse } from 'next/server';
import { requireHubContext } from '@/lib/integrations/hubServer';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProviderDefinition, PROVIDER_REGISTRY } from '@/lib/integrations/providerRegistry';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const auth = await requireHubContext(request);
  if (!auth.context) return auth.response!;
  const { data, error } = await getSupabaseAdmin().from('integration_providers')
    .select('provider_key,category,display_name,auth_strategies,capabilities,adapter_version,connection_mode,enabled')
    .eq('enabled',true).order('category').order('display_name');
  if (error) return NextResponse.json({ error: 'Unable to load connector options.' }, { status: 503 });
  const providers=(data||PROVIDER_REGISTRY).map((provider:any)=>({...provider,notes:getProviderDefinition(String(provider.provider_key))?.notes||'Provider-specific API verification is required before live calls.'}));
  return NextResponse.json({ providers, sandbox_tested: [], live_connected: [] });
}
