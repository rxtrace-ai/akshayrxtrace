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
  production_line_count?: number;
  assigned_user_count?: number;
};

type PlantSummary = {
  allocated: number;
  active: number;
  remaining: number;
  blocked?: boolean;
  reason?: string | null;
};
type LineRow = { id: string; plant_id: string; name: string; line_code: string; description?: string | null; is_active: boolean; printer_count?: number; assigned_user_count?: number };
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
  const [linesByPlant, setLinesByPlant] = useState<Record<string, LineRow[]>>({});
  const [lineFormOpen, setLineFormOpen] = useState(false);
  const [lineFormPlantId, setLineFormPlantId] = useState("");
  const [lineFormError, setLineFormError] = useState("");
  const [lineForm, setLineForm] = useState({ name: "", line_code: "", description: "", is_active: true });
  const [editingLineId, setEditingLineId] = useState("");
  const [lineDetails, setLineDetails] = useState<LineDetails | null>(null);

  const fetchLines = useCallback(async (plantId: string) => {
    if (!plantId) return [];
    const res = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plantId)}`);
    const body = await readPayload(res);
    if (!res.ok) {
      console.error("[Plant Management] production-line list failed", { plantId, status: res.status, body });
      throw new Error(res.status === 403 ? 'You do not have permission to view production lines for this plant.' : getApiErrorMessage(body, 'Unable to load production lines'));
    }
    const items = Array.isArray(body.items) ? body.items as LineRow[] : [];
    setLinesByPlant((previous) => ({ ...previous, [plantId]: items }));
    return items;
  }, []);
  function openLineForm(plant: PlantRow, line?: LineRow) {
    setLineFormPlantId(plant.id);
    setEditingLineId(line?.id || '');
    setLineForm({ name: line?.name || '', line_code: line?.line_code || '', description: line?.description || '', is_active: line?.is_active ?? true });
    setLineFormError('');
    setLineFormOpen(true);
  }
  async function saveLine(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lineFormPlantId) return;
    if (!lineForm.name.trim() || !lineForm.line_code.trim()) {
      setLineFormError('Line name and line code are required.');
      return;
    }
    setSaving(true); setLineFormError('');
    try {
      const response = await fetch('/api/user/plants/lines', {
        method: editingLineId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editingLineId
          ? { id: editingLineId, name: lineForm.name.trim(), line_code: lineForm.line_code.trim(), description: lineForm.description.trim() || null, is_active: lineForm.is_active }
          : { plant_id: lineFormPlantId, name: lineForm.name.trim(), line_code: lineForm.line_code.trim(), description: lineForm.description.trim() || null, is_active: lineForm.is_active }),
      });
      const body = await readPayload(response);
      if (!response.ok) {
        console.error('[Plant Management] production-line save failed', { plantId: lineFormPlantId, status: response.status, body });
        throw new Error(response.status === 403 ? 'You do not have permission to manage production lines for this plant.' : getApiErrorMessage(body, 'Unable to save production line'));
      }
      await fetchLines(lineFormPlantId);
      setLineFormOpen(false);
      setEditingLineId('');
      setMessage(`Production line ${body.item?.name || lineForm.name.trim()} saved.`);
    } catch (err: any) {
      setLineFormError(typeof err?.message === 'string' ? err.message : 'Unable to save production line');
    }
    finally { setSaving(false); }
  }
  async function setLineActive(line: LineRow) {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/user/plants/lines', { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ id:line.id, is_active:!line.is_active }) });
      const body = await readPayload(response);
      if (!response.ok) {
        console.error('[Plant Management] production-line status update failed', { plantId: line.plant_id, lineId: line.id, status: response.status, body });
        throw new Error(response.status === 403 ? 'You do not have permission to manage production lines for this plant.' : getApiErrorMessage(body, 'Unable to update production line'));
      }
      await fetchLines(line.plant_id);
      setMessage(`Production line ${line.name} ${line.is_active ? 'deactivated' : 'activated'}.`);
    } catch (err: any) { setError(err.message || 'Unable to update production line'); }
    finally { setSaving(false); }
  }
  async function showLineDetails(line: LineRow) {
    try {
      const response = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(line.plant_id)}&line_id=${encodeURIComponent(line.id)}`);
      const body = await readPayload(response);
      if (!response.ok) {
        console.error('[Plant Management] production-line details failed', { plantId: line.plant_id, lineId: line.id, status: response.status, body });
        throw new Error(response.status === 403 ? 'You do not have permission to view this production line.' : getApiErrorMessage(body, 'Unable to load line details'));
      }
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
        const linePayload = await readPayload(response);
        if (!response.ok) {
          console.error('[Plant Management] production-line list failed', { plantId: plant.id, status: response.status, body: linePayload });
          throw new Error(response.status === 403 ? `You do not have permission to view production lines for ${plant.name}.` : getApiErrorMessage(linePayload, 'Unable to load plant production lines'));
        }
        return [plant.id, Array.isArray(linePayload.items) ? linePayload.items : []] as const;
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
        body: JSON.stringify(editingPlantId ? { ...form, id: editingPlantId } : form),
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

  async function changePlantStatus(plant: PlantRow) {
    const activating = plant.status !== 'active';
    if (!window.confirm(`${activating ? 'Activate' : 'Deactivate'} ${plant.name}?`)) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const response = await fetch(`/api/user/plants/${encodeURIComponent(plant.id)}/${activating ? 'activate' : 'deactivate'}`, { method: 'POST' });
      const payload = await readPayload(response);
      if (!response.ok) throw new Error(getApiErrorMessage(payload, `Unable to ${activating ? 'activate' : 'deactivate'} plant`));
      setMessage(`${plant.name} ${activating ? 'activated' : 'deactivated'}.`);
      await fetchPlants();
    } catch (err: any) { setError(typeof err?.message === 'string' ? err.message : 'Unable to update plant status.'); }
    finally { setSaving(false); }
  }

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
                      <td className="px-2 py-2">{plant.name}<div className="text-xs text-gray-500">{plant.plant_code || 'No code'} · {plant.timezone || 'Timezone not set'}</div><Badge className={plant.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'}>{plant.status}</Badge><div className="text-xs text-gray-500">{plant.assigned_user_count || 0} assigned users</div></td>
                      <td className="px-2 py-2 align-top"><div className="space-y-1"><span className="text-xs text-gray-600">{plant.production_line_count ?? (linesByPlant[plant.id] || []).length} line(s)</span>{plant.status === 'active' && <div><Button size="sm" variant="outline" onClick={() => openLineForm(plant)}>Add Production Line</Button></div>}</div></td>
                      <td className="px-2 py-2">
                        {plant.street_address}, {plant.city_state}
                      </td>
                      <td className="px-2 py-2">{plant.location_description || "-"}</td>
                      <td className="px-2 py-2">
                        <Button size="sm" variant="outline" onClick={() => { setEditingPlantId(plant.id); setForm({ name: plant.name, street_address: plant.street_address || '', city_state: plant.city_state || '', location_description: plant.location_description || '', plant_code: plant.plant_code || '', timezone: plant.timezone || '', contact_email: plant.contact_email || '' }); setModalOpen(true); }}>Edit plant</Button>
                        <div className="mt-1"><Button size="sm" variant="outline" disabled={saving || (plant.status !== 'active' && Boolean(summary.blocked))} onClick={() => void changePlantStatus(plant)}>{plant.status === 'active' ? 'Deactivate' : 'Activate'}</Button></div>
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

      {plants.map((plant) => {
        const plantLines = linesByPlant[plant.id] || [];
        return <Card key={`lines-${plant.id}`}>
          <CardHeader className="flex flex-row items-center justify-between gap-3"><CardTitle>Production Lines · {plant.name}</CardTitle>{plant.status === 'active' && <Button size="sm" onClick={() => openLineForm(plant)}>Add Production Line</Button>}</CardHeader>
          <CardContent className="space-y-2">
            {plantLines.length === 0 ? <p className="text-sm text-gray-500">No production lines yet</p> : plantLines.map((line) => <div key={line.id} className="flex flex-wrap items-center justify-between gap-3 border-b py-2 last:border-0"><div><div className="font-medium">{line.name} <span className="text-sm font-normal text-gray-500">({line.line_code})</span></div><div className="text-xs text-gray-500">{line.is_active ? 'Active' : 'Inactive'} · {line.printer_count || 0} printers · {line.assigned_user_count || 0} assigned users</div>{line.description && <p className="mt-1 text-xs text-gray-500">{line.description}</p>}</div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={saving} onClick={() => openLineForm(plant, line)}>Edit</Button><Button size="sm" variant="outline" disabled={saving} onClick={() => void setLineActive(line)}>{line.is_active ? 'Deactivate' : 'Activate'}</Button><Button size="sm" variant="outline" onClick={() => void showLineDetails(line)}>View users and printers</Button></div></div>)}
            {plantLines.length === 0 && <Button size="sm" variant="outline" onClick={() => openLineForm(plant)}>Add Production Line</Button>}
          </CardContent>
        </Card>;
      })}

      {lineFormOpen && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4"><div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-lg"><div className="flex items-center justify-between"><h2 className="text-xl font-semibold">{editingLineId ? 'Edit Production Line' : 'Add Production Line'}</h2><Button variant="ghost" type="button" onClick={() => setLineFormOpen(false)}>Close</Button></div><p className="mt-1 text-sm text-gray-500">{plants.find((plant) => plant.id === lineFormPlantId)?.name}</p><form className="mt-5 space-y-4" onSubmit={saveLine}><div className="space-y-1"><label className="text-sm font-medium">Line name</label><Input aria-label="Line name" value={lineForm.name} onChange={(event) => setLineForm((previous) => ({ ...previous, name: event.target.value }))} required maxLength={120} /></div><div className="space-y-1"><label className="text-sm font-medium">Line code</label><Input aria-label="Line code" value={lineForm.line_code} onChange={(event) => setLineForm((previous) => ({ ...previous, line_code: event.target.value }))} required maxLength={64} /></div><div className="space-y-1"><label className="text-sm font-medium">Description (optional)</label><Textarea aria-label="Line description" value={lineForm.description} onChange={(event) => setLineForm((previous) => ({ ...previous, description: event.target.value }))} rows={3} /></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lineForm.is_active} onChange={(event) => setLineForm((previous) => ({ ...previous, is_active: event.target.checked }))} />Active</label>{lineFormError && <p role="alert" className="text-sm text-red-600">{lineFormError}</p>}<div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setLineFormOpen(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Saving...' : editingLineId ? 'Save Production Line' : 'Create Production Line'}</Button></div></form></div></div>}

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
