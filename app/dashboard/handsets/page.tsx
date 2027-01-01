"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { QRCodeSVG } from "qrcode.react";

type Handset = {
  id: string;
  status: string;
  device_id: string | null;
  platform: string | null;
  app_version: string | null;
  device_name: string | null;
  activated_at: string | null;
  disabled_at: string | null;
  plant_id?: string | null;
  production_line_id?: string | null;
  shipment_dispatch_enabled?: boolean;
  is_active: boolean;
};
type PlantOption = { id: string; name: string };
type LineOption = { id: string; plant_id: string; name: string; is_active?: boolean };

type TokenRow = {
  id: string;
  status: "issued" | "active" | "exhausted" | "expired" | "revoked";
  max_activations: number;
  activation_count: number;
  expires_at: string;
  created_at: string;
};

type LogRow = {
  id: string;
  event_type: string;
  created_at: string;
  metadata: Record<string, unknown>;
  handset_id: string | null;
};

export default function HandsetsPage() {
  const [loading, setLoading] = useState(true);
  const [canManage, setCanManage] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [plainToken, setPlainToken] = useState("");
  const [tokenExpiresAt, setTokenExpiresAt] = useState("");
  const [tokenMaxActivations, setTokenMaxActivations] = useState(0);
  const [expiryMinutes, setExpiryMinutes] = useState("15");
  const [maxActivations, setMaxActivations] = useState("1");
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [handsets, setHandsets] = useState<Handset[]>([]);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [plants, setPlants] = useState<PlantOption[]>([]);
  const [lines, setLines] = useState<LineOption[]>([]);
  const [scopes, setScopes] = useState<Record<string, { plant_id: string; production_line_id: string }>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const permissionsRes = await fetch('/api/user/permissions/context', { cache: 'no-store' });
      const permissionsJson = await permissionsRes.json().catch(() => ({}));
      if (!permissionsRes.ok) throw new Error(String(permissionsJson.error?.message || 'Unable to verify handset access.'));
      const allowed = permissionsJson.role === 'company_admin';
      setCanManage(allowed);
      if (!allowed) { setError('Only a Company Admin can manage handsets.'); return; }
      const [listRes, logsRes, plantsRes] = await Promise.all([
        fetch("/api/handset/list", { cache: "no-store" }),
        fetch("/api/user/scan-logs?limit=100", { cache: "no-store" }),
        fetch('/api/print/plants', { cache: 'no-store' }),
      ]);

      const [listJson, logsJson, plantsJson] = await Promise.all([listRes.json().catch(() => ({})), logsRes.json().catch(() => ({})), plantsRes.json().catch(() => ({}))]);

      if (!listRes.ok) {
        throw new Error(String(listJson.error || "Failed to load handsets"));
      }
      if (!logsRes.ok) {
        throw new Error(String(logsJson.error || "Failed to load logs"));
      }

      setHandsets(Array.isArray(listJson.handsets) ? listJson.handsets : []);
      setTokens(Array.isArray(listJson.tokens) ? listJson.tokens : []);
      setLogs(Array.isArray(logsJson.items) ? logsJson.items.map((item: any) => ({ id: item.id, event_type: item.status || 'scan', created_at: item.scanned_at || '', metadata: item.metadata || {}, handset_id: item.handset_id || null })) : []);
      const plantOptions = Array.isArray(plantsJson.items) ? plantsJson.items : [];
      setPlants(plantOptions);
      const lineResponses = await Promise.all(plantOptions.map((plant: PlantOption) => fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plant.id)}`, { cache: 'no-store' }).then((response) => response.json())));
      setLines(lineResponses.flatMap((payload: any) => payload.items || []));
      setScopes(Object.fromEntries((listJson.handsets || []).map((handset: Handset) => [handset.id, { plant_id: handset.plant_id || '', production_line_id: handset.production_line_id || '' }])));
    } catch (err: any) {
      setError(String(err?.message || "Failed to load handsets"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const activeHandsetCount = handsets.filter((h) => h.is_active).length;
  const tokenShareMessage = plainToken
    ? [
        `RxTrace handset activation token: ${plainToken}`,
        `Valid until: ${tokenExpiresAt ? new Date(tokenExpiresAt).toLocaleString() : "-"}`,
        `Max activations: ${tokenMaxActivations > 0 ? String(tokenMaxActivations) : "-"}`,
        "Open the scanner app, tap Activate, and enter this token.",
      ].join("\n")
    : "";

  if (canManage === false) return <div className="max-w-6xl rounded-lg border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">Only a Company Admin can manage handsets.</div>;

  async function handleCreateToken() {
    setError("");
    setSuccess("");
    setPlainToken("");
    setTokenExpiresAt("");
    setTokenMaxActivations(0);

    const payload = {
      expiry_minutes: Number(expiryMinutes || 15),
      max_activations: Number(maxActivations || 1),
    };

    const res = await fetch("/api/handset/token/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));

    if (!res.ok) {
      setError(String(json.error || "Token creation failed"));
      return;
    }

    setPlainToken(String(json.token || ""));
    setTokenExpiresAt(String(json.expires_at || ""));
    setTokenMaxActivations(Number(json.max_activations || 0));
    setSuccess("Token generated. Copy it now; it is shown once.");
    await refresh();
  }

  async function handleDisableHandset(handsetId: string) {
    setError("");
    setSuccess("");
    const res = await fetch(`/api/handset/${handsetId}/disable`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(String(json.error || "Failed to disable handset"));
      return;
    }
    setSuccess("Handset disabled");
    await refresh();
  }

  async function saveHandsetScope(handsetId: string) {
    const scope = scopes[handsetId] || { plant_id: '', production_line_id: '' };
    if (Boolean(scope.plant_id) !== Boolean(scope.production_line_id)) { setError('Choose both a plant and production line.'); return; }
    const handset = handsets.find((item) => item.id === handsetId);
    const res = await fetch(`/api/handset/${handsetId}/scope`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...scope, shipment_dispatch_enabled: handset?.shipment_dispatch_enabled === true }) });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) { setError(String(payload.error?.message || payload.error || 'Unable to save handset assignment.')); return; }
    setSuccess('Handset assigned to its production line.');
    await refresh();
  }

  async function handleRevokeToken(tokenId: string) {
    setError("");
    setSuccess("");
    const res = await fetch("/api/handset/token/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token_id: tokenId }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(String(json.error || "Failed to revoke token"));
      return;
    }
    setSuccess("Token revoked");
    await refresh();
  }

  return (
    <div className="max-w-6xl space-y-6">
      <div>
        <h1 className="text-3xl font-semibold text-gray-900">Handsets</h1>
        <p className="text-sm text-gray-600">Token-based multi-device activation and handset controls.</p>
      </div>

      {error ? (
        <Alert className="border-red-200 bg-red-50">
          <AlertDescription className="text-red-700">{error}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert className="border-green-200 bg-green-50">
          <AlertDescription className="text-green-700">{success}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Active Handsets</CardTitle>
            <CardDescription>Counted against current entitlement</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-semibold">{activeHandsetCount}</div>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>Generate Token</CardTitle>
            <CardDescription>Returns plaintext token once. Share securely.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Input type="number" min={5} max={1440} value={expiryMinutes} onChange={(e) => setExpiryMinutes(e.target.value)} placeholder="Expiry minutes" aria-label="Activation QR expiry in minutes" />
              <Input
                type="number"
                min={1}
                max={10}
                value={maxActivations}
                onChange={(e) => setMaxActivations(e.target.value)}
                placeholder="Max activations"
              />
            </div>
            <Button onClick={handleCreateToken}>Generate Token</Button>
            {plainToken ? (
              <div className="space-y-3 rounded-md border bg-gray-50 p-3">
                <div className="flex flex-wrap items-center gap-4"><QRCodeSVG value={plainToken} size={192} level="M" marginSize={3} aria-label="One-time handset activation QR code" /><div className="font-mono text-sm tracking-wide">{plainToken}</div></div>
                <div className="text-xs text-gray-600">
                  Valid until: {tokenExpiresAt ? new Date(tokenExpiresAt).toLocaleString() : "-"} | Max activations:{" "}
                  {tokenMaxActivations > 0 ? tokenMaxActivations : "-"}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild type="button" variant="outline">
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(tokenShareMessage)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Share via WhatsApp
                    </a>
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Activation Tokens</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {loading ? <p className="text-sm text-gray-500">Loading...</p> : null}
          {tokens.length === 0 && !loading ? <p className="text-sm text-gray-500">No tokens issued yet.</p> : null}
          {tokens.map((token) => (
            <div key={token.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
              <div>
                <div className="font-medium">{token.status.toUpperCase()}</div>
                <div className="text-gray-600">{token.activation_count} / {token.max_activations} activations</div>
                <div className="text-gray-500">Expires: {new Date(token.expires_at).toLocaleString()}</div>
              </div>
              {token.status !== "revoked" ? (
                <Button variant="outline" onClick={() => handleRevokeToken(token.id)}>Revoke</Button>
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Handsets</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {handsets.length === 0 && !loading ? <p className="text-sm text-gray-500">No handsets yet.</p> : null}
          {handsets.map((h) => (
            <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
              <div>
                <div className="font-medium">{h.device_name || h.device_id || h.id}</div>
                <div className="text-gray-600">Status: {h.status}</div>
                <div className="text-gray-500">Activated: {h.activated_at ? new Date(h.activated_at).toLocaleString() : "-"}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label={`Plant for ${h.device_name || h.id}`} className="rounded border px-2 py-1" value={scopes[h.id]?.plant_id || ''} onChange={(event) => setScopes((old) => ({ ...old, [h.id]: { plant_id: event.target.value, production_line_id: '' } }))}><option value="">Select plant</option>{plants.map((plant) => <option key={plant.id} value={plant.id}>{plant.name}</option>)}</select>
                <select aria-label={`Production line for ${h.device_name || h.id}`} className="rounded border px-2 py-1" value={scopes[h.id]?.production_line_id || ''} disabled={!scopes[h.id]?.plant_id} onChange={(event) => setScopes((old) => ({ ...old, [h.id]: { ...old[h.id], production_line_id: event.target.value } }))}><option value="">Select line</option>{lines.filter((line) => line.plant_id === scopes[h.id]?.plant_id && line.is_active).map((line) => <option key={line.id} value={line.id}>{line.name}</option>)}</select>
                <label className="flex items-center gap-2"><input type="checkbox" checked={h.shipment_dispatch_enabled === true} onChange={(event) => setHandsets((old) => old.map((row) => row.id === h.id ? { ...row, shipment_dispatch_enabled: event.target.checked } : row))} />Allow shipment dispatch</label>
                <Button size="sm" variant="outline" onClick={() => void saveHandsetScope(h.id)}>Save assignment and permissions</Button>
              </div>
              {h.is_active ? <Button variant="outline" onClick={() => handleDisableHandset(h.id)}>Disable</Button> : null}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Logs</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {logs.length === 0 && !loading ? <p className="text-sm text-gray-500">No log events yet.</p> : null}
          {logs.map((log) => (
            <div key={log.id} className="rounded-md border p-3 text-sm">
              <div className="font-medium">{log.event_type}</div>
              <div className="text-gray-500">{new Date(log.created_at).toLocaleString()}</div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
