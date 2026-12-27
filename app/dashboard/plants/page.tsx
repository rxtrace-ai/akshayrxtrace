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
  street_address: string;
  city_state: string;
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
type LineRow = { id: string; plant_id: string; name: string; is_active: boolean };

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
  const [form, setForm] = useState({
    name: "",
    street_address: "",
    city_state: "",
    location_description: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [linePlantId, setLinePlantId] = useState("");
  const [lines, setLines] = useState<LineRow[]>([]);
  const [lineName, setLineName] = useState("");

  const fetchLines = useCallback(async (plantId: string) => {
    if (!plantId) { setLines([]); return; }
    const res = await fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plantId)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Unable to load production lines');
    setLines(body.items || []);
  }, []);
  useEffect(() => { fetchLines(linePlantId).catch((err) => setError(err.message)); }, [linePlantId, fetchLines]);
  async function saveLine() {
    if (!linePlantId || !lineName.trim()) return;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/user/plants/lines', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ plant_id:linePlantId, name:lineName.trim() }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to save line');
      setLineName(''); setMessage(`Production line ${body.item.name} added.`); await fetchLines(linePlantId);
    } catch (err: any) { setError(err.message || 'Unable to save line'); }
    finally { setSaving(false); }
  }
  async function disableLine(line: LineRow) {
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/user/plants/lines', { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ id:line.id, is_active:false }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Unable to disable line');
      await fetchLines(linePlantId);
    } catch (err: any) { setError(err.message || 'Unable to disable line'); }
    finally { setSaving(false); }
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
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/user/plants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const payload = await readPayload(res);
      if (!res.ok) {
        throw new Error(getApiErrorMessage(payload, "Failed to activate plant"));
      }
      const plantName = typeof payload.plant?.name === "string" ? payload.plant.name.trim() : "";
      const plantStatus = typeof payload.plant?.status === "string" ? payload.plant.status.trim() : "";
      setForm({ name: "", street_address: "", city_state: "", location_description: "" });
      setModalOpen(false);
      setMessage(plantName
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
        <Button onClick={() => setModalOpen(true)} disabled={Boolean(summary.blocked)}>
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
                    <th className="px-2 py-2">Name</th>
                    <th className="px-2 py-2">Lines</th>
                    <th className="px-2 py-2">Address</th>
                    <th className="px-2 py-2">Location</th>
                    <th className="px-2 py-2">Status</th>
                    <th className="px-2 py-2">Activated</th>
                  </tr>
                </thead>
                <tbody>
                  {plants.map((plant) => (
                    <tr key={plant.id} className="border-t border-gray-100">
                      <td className="px-2 py-2">{plant.name}</td>
                      <td className="px-2 py-2"><Button size="sm" variant="outline" onClick={() => setLinePlantId(plant.id)}>Production lines</Button></td>
                      <td className="px-2 py-2">
                        {plant.street_address}, {plant.city_state}
                      </td>
                      <td className="px-2 py-2">{plant.location_description || "-"}</td>
                      <td className="px-2 py-2">
                        <Badge
                          className={
                            plant.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-700"
                          }
                        >
                          {plant.status}
                        </Badge>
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
          <div className="flex gap-2"><Input aria-label="Production line name" placeholder="Line name" value={lineName} onChange={(event) => setLineName(event.target.value)} /><Button disabled={saving || !lineName.trim()} onClick={() => void saveLine()}>Add line</Button></div>
          {lines.map((line) => <div key={line.id} className="flex items-center justify-between border-b py-2"><span>{line.name}</span><Button variant="outline" size="sm" disabled={saving} onClick={() => void disableLine(line)}>Disable</Button></div>)}
          {!lines.length && <p className="text-sm text-gray-500">No production lines configured for this plant.</p>}
        </CardContent>
      </Card>}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">Activate Plant</h2>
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
              {error && (
                <p className="text-sm text-red-600">{error}</p>
              )}
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="ghost" type="button" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving || Boolean(summary.blocked)}>
                  {saving ? "Activating..." : "Activate Plant"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
