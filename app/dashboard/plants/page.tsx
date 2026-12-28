"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useSubscriptionSummary } from "@/lib/hooks/useSubscriptionSummary";
import { getApiErrorMessage } from "@/lib/api/clientError";

type PlantRow = {
  id: string;
  name: string;
  plant_code?: string | null;
  street_address: string;
  city_state: string;
  timezone?: string | null;
  contact_email?: string | null;
  location_description?: string | null;
  status: "active" | "deactivated";
  activated_at: string | null;
  created_at: string;
};

type PlantSummary = {
  allocated: number;
  active: number;
  remaining: number;
  blocked?: boolean;
  reason?: string | null;
};
type LineRow = { id: string; plant_id: string; name: string; line_code?: string | null; is_active: boolean; printer_count?: number; assigned_user_count?: number };
type LineDetails = LineRow & { assigned_users: Array<{ seats?: { full_name?: string | null; email?: string | null; role?: string | null } | null }>; printer_profiles: Array<{ id: string; printer_name: string; model?: string | null; is_active: boolean }> };

export default function DashboardPlantsPage() {
  const [plants, setPlants] = useState<PlantRow[]>([]);
  const [summary, setSummary] = useState<PlantSummary>({
    allocated: 0,
    active: 0,
    remaining: 0,
  });
  const { data: subscriptionSummary } = useSubscriptionSummary();
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPlantId, setEditingPlantId] = useState('');
  const [form, setForm] = useState({
    name: "",
    street_address: "",
    city_state: "",
    location_description: "",
    plant_code: "",
    timezone: "",
    contact_email: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [linePlantId, setLinePlantId] = useState("");
  const [lines, setLines] = useState<LineRow[]>([]);
  const [linesByPlant, setLinesByPlant] = useState<Record<string, LineRow[]>>({});
  const [lineName, setLineName] = useState("");
  const [lineCode, setLineCode] = useState("");
  const [editingLineId, setEditingLineId] = useState("");
  const [lineDetails, setLineDetails] = useState<LineDetails | null>(null);

  const fetchLines = useCallback(async (plantId: string) => {
    if (!plantId) { setLines([]); return; }
    const res = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plantId)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Unable to load production lines');
    setLines(body.items || []);
    setLinesByPlant((previous) => ({ ...previous, [plantId]: body.items || [] }));
  }, []);
  useEffect(() => { fetchLines(linePlantId).catch((err) => setError(err.message)); }, [linePlantId, fetchLines]);
  async function saveLine() {
    if (!linePlantId || !lineName.trim()) return;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/user/plants/lines', { method:editingLineId ? 'PATCH' : 'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(editingLineId ? { id:editingLineId, name:lineName.trim(), line_code:lineCode.trim() || null } : { plant_id:linePlantId, name:lineName.trim(), line_code:lineCode.trim() || null }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to save line');
      setLineName(''); setLineCode(''); setEditingLineId(''); setMessage(`Production line ${body.item.name} saved.`); await fetchLines(linePlantId);
    } catch (err: any) { setError(err.message || 'Unable to save line'); }
    finally { setSaving(false); }
  }
  async function setLineActive(line: LineRow) {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/user/plants/lines', { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ id:line.id, is_active:!line.is_active }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to update line');
      await fetchLines(line.plant_id);
    } catch (err: any) { setError(err.message || 'Unable to update line'); }
    finally { setSaving(false); }
  }
  async function showLineDetails(line: LineRow) {
    try {
      const response = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(line.plant_id)}&line_id=${encodeURIComponent(line.id)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to load line details');
      setLineDetails(body.item);
    } catch (err: any) { setError(err.message || 'Unable to load line details'); }
  }

  const readPayload = async (response: Response): Promise<Record<string, any>> => {
    const payload: unknown = await response.json().catch(() => null);
    return payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, any>)
      : {};
  };

  const fetchPlants = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/user/plants");
      const payload = await readPayload(res);
      if (!res.ok) {
        throw new Error(getApiErrorMessage(payload, "Failed to load plants"));
      }
      const plantRows = Array.isArray(payload.plants) ? payload.plants : [];
      setPlants(plantRows);
      const lineResults = await Promise.all(plantRows.map(async (plant: PlantRow) => {
        const response = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plant.id)}`, { cache: 'no-store' });
        const linePayload = await response.json();
        if (!response.ok) throw new Error(linePayload.error || 'Unable to load plant production lines');
        return [plant.id, linePayload.items || []] as const;
      }));
      setLinesByPlant(Object.fromEntries(lineResults));
      const activeCount = payload.summary?.active ?? plantRows.filter((p: any) => p?.status === "active").length;
      const allocated = subscriptionSummary?.entitlement?.limits?.plant ?? payload.summary?.allocated ?? 0;
      const remaining = subscriptionSummary?.entitlement?.remaining?.plant ?? payload.summary?.remaining ?? Math.max(allocated - activeCount, 0);
      const blocked = subscriptionSummary?.decisions?.plants?.blocked ?? false;
      const reason = subscriptionSummary?.decisions?.plants?.code ?? null;
      setSummary({
        allocated,
        active: activeCount,
        remaining,
        blocked,
        reason,
      });
    } catch (err: any) {
      setError(typeof err?.message === "string" ? err.message : "Unable to load plant data");
    } finally {
      setLoading(false);
    }
  }, [subscriptionSummary]);

  useEffect(() => {
    fetchPlants();
  }, [fetchPlants]);

  useEffect(() => {
    if (!subscriptionSummary) return;
    setSummary((prev) => ({
      ...prev,
      allocated: subscriptionSummary.entitlement?.limits?.plant ?? prev.allocated,
      remaining: subscriptionSummary.entitlement?.remaining?.plant ?? prev.remaining,
      blocked: subscriptionSummary.decisions?.plants?.blocked ?? prev.blocked,
      reason: subscriptionSummary.decisions?.plants?.code ?? prev.reason,
    }));
  }, [subscriptionSummary]);

  const handleActivate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const editing = Boolean(editingPlantId);
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/user/plants", {
        method: editingPlantId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editingPlantId ? { ...form, id: editingPlantId, address: form.street_address } : form),
      });
      const payload = await readPayload(res);
      if (!res.ok) {
        throw new Error(getApiErrorMessage(payload, "Failed to activate plant"));
      }
      const plantName = typeof payload.plant?.name === "string" ? payload.plant.name.trim() : "";
      const plantStatus = typeof payload.plant?.status === "string" ? payload.plant.status.trim() : "";
      setForm({ name: "", street_address: "", city_state: "", location_description: "", plant_code: "", timezone: "", contact_email: "" });
      setEditingPlantId('');
      setModalOpen(false);
      setMessage(editing ? 'Plant details updated.' : plantName
        ? `${plantName} ${plantStatus ? `(${plantStatus}) ` : ""}activated successfully.`
        : "Plant activated successfully.");
      await fetchPlants();
    } catch (err: any) {
      setError(typeof err?.message === "string" ? err.message : "Unable to activate plant");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-3xl font-semibold">Plant Management</h1>
          <p className="text-sm text-gray-500 max-w-xl">
            All plants belong to your company tenant. Activate new plants when your subscription allows.
          </p>
        </div>
        <Button onClick={() => { setEditingPlantId(''); setModalOpen(true); }} disabled={Boolean(summary.blocked)}>
          Activate Plant
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Allocated</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.allocated}</p>
            <p className="text-sm text-gray-500">Total plants allowed by entitlement</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Active</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.active}</p>
            <p className="text-sm text-gray-500">Plants ready to receive seat invites</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Remaining</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.remaining}</p>
            <p className="text-sm text-gray-500">Subscription quota remaining</p>
          </CardContent>
        </Card>
      </div>
      {summary.blocked && (
        <p className="text-sm text-rose-600">
          Plant activation blocked: {summary.reason || "quota_exceeded"}
        </p>
      )}
      {message && <p role="status" className="text-sm text-green-700">{message}</p>}

      <Card>
        <CardHeader>
          <CardTitle>Plants</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <p className="text-sm text-gray-500">Loading plants...</p>
          ) : plants.length === 0 ? (
            <p className="text-sm text-gray-500">No plants activated yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-gray-400">
                  <tr>
                    <th className="px-2 py-2">Plant / Status</th>
                    <th className="px-2 py-2">Production Lines</th>
                    <th className="px-2 py-2">Address</th>
                    <th className="px-2 py-2">Location</th>
                    <th className="px-2 py-2">Actions</th>
                    <th className="px-2 py-2">Activated</th>
                  </tr>
                </thead>
                <tbody>
                  {plants.map((plant) => (
                    <tr key={plant.id} className="border-t border-gray-100">
                      <td className="px-2 py-2">{plant.name}<div className="text-xs text-gray-500">{plant.plant_code || 'No code'} · {plant.timezone || 'Timezone not set'}</div><Badge className={plant.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'}>{plant.status}</Badge></td>
                      <td className="px-2 py-2 align-top"><div className="space-y-1">{(linesByPlant[plant.id] || []).length ? (linesByPlant[plant.id] || []).map((line) => <div key={line.id} className="text-xs"><span className="font-medium">{line.name}</span>{line.line_code ? ` · ${line.line_code}` : ''}<span className="text-gray-500"> · {line.is_active ? 'Active' : 'Inactive'} · {line.printer_count || 0} printers · {line.assigned_user_count || 0} users</span></div>) : <span className="text-xs text-gray-500">No production lines</span>}<Button size="sm" variant="outline" onClick={() => setLinePlantId(plant.id)}>Manage lines</Button></div></td>
                      <td className="px-2 py-2">
                        {plant.street_address}, {plant.city_state}
                      </td>
                      <td className="px-2 py-2">{plant.location_description || "-"}</td>
                      <td className="px-2 py-2">
                        <Button size="sm" variant="outline" onClick={() => { setEditingPlantId(plant.id); setForm({ name: plant.name, street_address: plant.street_address || '', city_state: plant.city_state || '', location_description: plant.location_description || '', plant_code: plant.plant_code || '', timezone: plant.timezone || '', contact_email: plant.contact_email || '' }); setModalOpen(true); }}>Edit plant</Button>
                      </td>
                      <td className="px-2 py-2">
                        {plant.activated_at
                          ? new Date(plant.activated_at).toLocaleDateString()
                          : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {linePlantId && <Card>
        <CardHeader><CardTitle>Production lines · {plants.find((plant) => plant.id === linePlantId)?.name}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2"><Input aria-label="Production line name" placeholder="Line name" value={lineName} onChange={(event) => setLineName(event.target.value)} /><Input aria-label="Production line code" placeholder="Line code (optional)" value={lineCode} onChange={(event) => setLineCode(event.target.value)} /><Button disabled={saving || !lineName.trim()} onClick={() => void saveLine()}>{editingLineId ? 'Save line' : 'Add Production Line'}</Button>{editingLineId && <Button variant="ghost" onClick={() => { setEditingLineId(''); setLineName(''); setLineCode(''); }}>Cancel edit</Button>}</div>
          {lines.map((line) => <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2"><span>{line.name}{line.line_code ? ` · ${line.line_code}` : ''}<span className="ml-2 text-xs text-gray-500">{line.is_active ? 'Active' : 'Inactive'} · {line.printer_count || 0} printers · {line.assigned_user_count || 0} users</span></span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={saving} onClick={() => { setEditingLineId(line.id); setLineName(line.name); setLineCode(line.line_code || ''); }}>Edit</Button><Button variant="outline" size="sm" disabled={saving} onClick={() => void setLineActive(line)}>{line.is_active ? 'Deactivate' : 'Activate'}</Button><Button variant="outline" size="sm" onClick={() => void showLineDetails(line)}>View users and printers</Button></div></div>)}
          {!lines.length && <p className="text-sm text-gray-500">No production lines configured for this plant.</p>}
        </CardContent>
      </Card>}

      {lineDetails && <Card><CardHeader><CardTitle>{lineDetails.name} · assigned users and printer profiles</CardTitle></CardHeader><CardContent className="grid gap-4 md:grid-cols-2"><div><h3 className="mb-2 font-medium">Assigned users</h3>{lineDetails.assigned_users.length ? lineDetails.assigned_users.map((assignment, index) => <div className="border-b py-1 text-sm" key={`${assignment.seats?.email || index}`}>{assignment.seats?.full_name || assignment.seats?.email || 'User'}{assignment.seats?.role ? ` · ${assignment.seats.role}` : ''}</div>) : <p className="text-sm text-gray-500">No users assigned.</p>}</div><div><h3 className="mb-2 font-medium">Printer profiles</h3>{lineDetails.printer_profiles.length ? lineDetails.printer_profiles.map((printer) => <div className="border-b py-1 text-sm" key={printer.id}>{printer.printer_name}{printer.model ? ` · ${printer.model}` : ''} · {printer.is_active ? 'Active' : 'Inactive'}</div>) : <p className="text-sm text-gray-500">No printer profiles assigned.</p>}</div><Button variant="ghost" onClick={() => setLineDetails(null)}>Close details</Button></CardContent></Card>}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">{editingPlantId ? 'Edit Plant' : 'Activate Plant'}</h2>
              <button
                className="text-gray-500 hover:text-gray-800"
                onClick={() => setModalOpen(false)}
              >
                Close
              </button>
            </div>
            <p className="text-sm text-gray-500 mt-1">
              Provide the plant details that will appear on your invite flows.
            </p>
            <form className="mt-6 space-y-4" onSubmit={handleActivate}>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Plant Name</label>
                <Input
                  value={form.name}
                  onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                  required
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-1"><label className="text-sm font-medium text-gray-700">Plant Code</label><Input value={form.plant_code} onChange={(event) => setForm((prev) => ({ ...prev, plant_code: event.target.value }))} /></div><div className="space-y-1"><label className="text-sm font-medium text-gray-700">Timezone</label><Input placeholder="e.g. Asia/Kolkata" value={form.timezone} onChange={(event) => setForm((prev) => ({ ...prev, timezone: event.target.value }))} /></div></div>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Complete Address</label>
                <Textarea
                  value={form.street_address}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, street_address: event.target.value }))
                  }
                  rows={3}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">City / State</label>
                <Input
                  value={form.city_state}
                  onChange={(event) => setForm((prev) => ({ ...prev, city_state: event.target.value }))}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Location Description</label>
                <Textarea
                  value={form.location_description}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, location_description: event.target.value }))
                  }
                  rows={2}
                  placeholder="E.g., Warehouse 3 / Site A"
                />
              </div>
              <div className="space-y-1"><label className="text-sm font-medium text-gray-700">Contact Email</label><Input type="email" value={form.contact_email} onChange={(event) => setForm((prev) => ({ ...prev, contact_email: event.target.value }))} /></div>
              {error && (
                <p className="text-sm text-red-600">{error}</p>
              )}
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="ghost" type="button" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving || Boolean(summary.blocked)}>
                  {saving ? "Saving..." : editingPlantId ? "Save Plant" : "Activate Plant"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
