'use client';

import { useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type Integration = { mode: 'sandbox' | 'production'; enabled: boolean; endpoint_url: string | null; credential_configured: boolean; connection_status: string };
type Profile = { enabled: boolean; fields: { productRegistration: boolean; manufacturingSiteGln: boolean; batch: boolean; mfd: boolean; expiry: boolean }; identifiers: { productRegistration?: string; manufacturingSiteGln?: string } };

export default function RegulatoryPortalsPage() {
  const [integration, setIntegration] = useState<Integration>({ mode: 'sandbox', enabled: false, endpoint_url: '', credential_configured: false, connection_status: 'not_connected' });
  const [credential, setCredential] = useState('');
  const [profile, setProfile] = useState<Profile>({ enabled: false, fields: { productRegistration: true, manufacturingSiteGln: false, batch: true, mfd: true, expiry: true }, identifiers: {} });
  const [lastSubmission, setLastSubmission] = useState<any>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch('/api/integrations/regulatory', { cache: 'no-store' }).then((r) => r.json()).then((data) => {
    const found = data?.integrations?.find((row: any) => row.provider_key === 'trusttags');
    if (found) setIntegration({ ...found, endpoint_url: found.endpoint_url || '' });
    const kenya = data?.profiles?.find((row: any) => row.country_code === 'KE');
    if (kenya) setProfile((current) => ({ enabled: kenya.enabled, fields: { ...current.fields, ...(kenya.config?.fields || {}) }, identifiers: kenya.config?.identifiers || {} }));
    setLastSubmission(data?.last_submission || null);
  }).catch(() => setMessage('Could not load integration settings.')); }, []);
  async function save() {
    setBusy(true); setMessage('');
    try {
      const res = await fetch('/api/integrations/regulatory', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ country_code: 'KE', provider_key: 'trusttags', mode: integration.mode, enabled: integration.enabled, endpoint_url: integration.endpoint_url, credential, profile_enabled: profile.enabled, profile: { fields: profile.fields, identifiers: profile.identifiers } }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Save failed');
      setMessage(body.message); setCredential('');
      setIntegration((value) => ({ ...value, credential_configured: body.credential_configured || value.credential_configured, connection_status: body.credential_configured ? 'configured' : value.connection_status }));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Save failed'); }
    finally { setBusy(false); }
  }
  return <div className="mx-auto max-w-3xl space-y-6">
    <div><h1 className="text-3xl font-semibold">Regulatory Portals</h1><p className="mt-1 text-sm text-gray-600">Configure country profiles and portal connection metadata.</p></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Alert className="border-amber-200 bg-amber-50"><AlertDescription>TrustTags live submission is not connected. The vendor API guide and sandbox credentials have not been verified. Saving credentials does not send data.</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Kenya · TrustTags</CardTitle><CardDescription>Server-side credentials are encrypted before storage and never returned to this screen.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div><Label>Country</Label><Input value="Kenya (KE)" disabled /></div>
      <div><Label>Provider</Label><Input value="TrustTags" disabled /></div>
      <div><Label>Environment</Label><Select value={integration.mode} onValueChange={(value: 'sandbox' | 'production') => setIntegration((old) => ({ ...old, mode: value }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="sandbox">Sandbox</SelectItem><SelectItem value="production">Production (configuration only)</SelectItem></SelectContent></Select></div>
      <div><Label htmlFor="endpoint">Endpoint URL</Label><Input id="endpoint" type="url" placeholder="https://vendor-provided-host/..." value={integration.endpoint_url || ''} onChange={(event) => setIntegration((old) => ({ ...old, endpoint_url: event.target.value }))} /></div>
      <div><Label htmlFor="credential">Credential {integration.credential_configured && '(already configured; leave blank to retain)'}</Label><Input id="credential" type="password" autoComplete="new-password" value={credential} onChange={(event) => setCredential(event.target.value)} /></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={integration.enabled} onChange={(event) => setIntegration((old) => ({ ...old, enabled: event.target.checked }))} /> Enable this configuration</label>
      <p className="text-sm text-gray-600">Connection status: {integration.connection_status}. Live protocol confirmation is intentionally unavailable.</p>
      <p className="text-sm text-gray-600">Last submission: {lastSubmission ? `${lastSubmission.status} · ${new Date(lastSubmission.submitted_at).toLocaleString()}` : 'None recorded'}</p>
      <Button disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save configuration'}</Button>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Kenya profile requirements</CardTitle><CardDescription>Configurable validation flags. This profile does not certify regulatory compliance.</CardDescription></CardHeader><CardContent className="space-y-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={profile.enabled} onChange={(event) => setProfile((old) => ({ ...old, enabled: event.target.checked }))} /> Enable Kenya validation profile</label>
      {(['productRegistration','manufacturingSiteGln','batch','mfd','expiry'] as const).map((field) => <label key={field} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={profile.fields[field]} onChange={(event) => setProfile((old) => ({ ...old, fields: { ...old.fields, [field]: event.target.checked } }))} /> Require {field === 'mfd' ? 'manufacturing date' : field === 'expiry' ? 'expiry date' : field === 'batch' ? 'batch/lot' : field === 'productRegistration' ? 'product registration identifier' : 'manufacturing-site GLN'}</label>)}
      <div><Label htmlFor="product-reg-id">Default product registration identifier</Label><Input id="product-reg-id" value={profile.identifiers.productRegistration || ''} onChange={(event) => setProfile((old) => ({ ...old, identifiers: { ...old.identifiers, productRegistration: event.target.value } }))} /></div>
      <div><Label htmlFor="plant-gln">Default manufacturing-site GLN</Label><Input id="plant-gln" value={profile.identifiers.manufacturingSiteGln || ''} onChange={(event) => setProfile((old) => ({ ...old, identifiers: { ...old.identifiers, manufacturingSiteGln: event.target.value } }))} /></div>
    </CardContent></Card>
  </div>;
}
