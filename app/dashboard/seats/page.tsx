"use client";

import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readableApiError } from "@/lib/api/error-message";

type SeatSummary = {
  allocated: number;
  active: number;
  pending: number;
  remaining: number;
  blocked?: boolean;
  reason?: string | null;
};

type SeatRow = {
  id: string;
  user_id: string | null;
  email: string | null;
  full_name: string | null;
  role: string | null;
  status: string | null;
  active: boolean | null;
  last_activity?: string | null;
  invited_at: string | null;
  activated_at: string | null;
  assigned_plants: Array<{ id: string; name: string | null; status: string | null; assignment_status?: string }>;
  assigned_lines?: Array<{ id: string; name: string | null; plant_id: string; is_active?: boolean; assignment_status?: string }>;
  invitation: {
    id: string;
    status: string;
    expires_at: string | null;
    consumed_at: string | null;
  } | null;
};

type PlantOption = {
  id: string;
  name: string;
  status: string;
};
type LineOption = { id: string; name: string; plant_id: string; is_active: boolean };

export default function SeatsManagementPage() {
  const [summary, setSummary] = useState<SeatSummary>({
    allocated: 0,
    active: 0,
    pending: 0,
    remaining: 0,
  });
  const [rows, setRows] = useState<SeatRow[]>([]);
  const [actorRole, setActorRole] = useState('');
  const [actorUserId, setActorUserId] = useState('');
  const [plants, setPlants] = useState<PlantOption[]>([]);
  const [lines, setLines] = useState<LineOption[]>([]);
  const [editingSeatId, setEditingSeatId] = useState('');
  const [editingPlantSeatId, setEditingPlantSeatId] = useState('');
  const [selectedPlantIds, setSelectedPlantIds] = useState<string[]>([]);
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [selectedLinePlantId, setSelectedLinePlantId] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    full_name: "",
    email: "",
    role: "operator",
    plant_ids: [] as string[],
    line_ids: [] as string[],
  });

  const selectedPlants = useMemo(
    () => new Set(form.plant_ids),
    [form.plant_ids]
  );

  async function fetchData() {
    setLoading(true);
    setError(null);
    try {
      const [seatsRes, plantsRes] = await Promise.all([
        fetch("/api/user/seats", { cache: "no-store" }),
        fetch("/api/user/seats/plants", { cache: "no-store" }),
      ]);
      const seatsPayload = await seatsRes.json();
      const plantsPayload = await plantsRes.json();

      if (!seatsRes.ok) {
        throw new Error(readableApiError(seatsPayload, "Failed to load seats"));
      }
      if (!plantsRes.ok) {
        throw new Error(readableApiError(plantsPayload, "Failed to load plants"));
      }

      setSummary(seatsPayload.summary || { allocated: 0, active: 0, pending: 0, remaining: 0 });
      setActorRole(String(seatsPayload.current_role || ''));
      setActorUserId(String(seatsPayload.actor_user_id || ''));
      setRows(seatsPayload.seats || []);
      setPlants(plantsPayload.plants || []);
      const lineResponses = await Promise.all((plantsPayload.plants || []).map((plant: PlantOption) => fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plant.id)}`, { cache: 'no-store' }).then((response) => response.json())));
      setLines(lineResponses.flatMap((payload: any) => payload.items || []));
    } catch (err: any) {
      setError(readableApiError(err, "Unable to load seat data"));
    } finally {
      setLoading(false);
    }
  }

  async function saveSeatLines(seatId: string) {
    if (!window.confirm('Save these production-line assignments?')) return;
    setSaving(true); setError(null); setSuccess(null);
    try {
      const response = await fetch(`/api/user/seats/${seatId}/lines`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line_ids: selectedLineIds }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(readableApiError(payload, 'Unable to update line assignments.'));
      setEditingSeatId(''); setSuccess('Production-line assignments saved.'); await fetchData();
    } catch (err: any) { setError(readableApiError(err, 'Unable to update line assignments.')); }
    finally { setSaving(false); }
  }

  async function saveSeatPlants(seatId: string) {
    if (!window.confirm('Save these plant assignments?')) return;
    setSaving(true); setError(null); setSuccess(null);
    try {
      const response = await fetch(`/api/user/seats/${seatId}/plants`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plant_ids: selectedPlantIds }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(readableApiError(payload, 'Unable to update plant assignments.'));
      setEditingPlantSeatId(''); setSuccess('Plant assignments saved.'); await fetchData();
    } catch (err: any) { setError(readableApiError(err, 'Unable to update plant assignments.')); }
    finally { setSaving(false); }
  }

  async function updateSeatRole(seatId: string, role: string) {
    setSaving(true); setError(null); setSuccess(null);
    try {
      const response = await fetch('/api/user/seats', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: seatId, role }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(readableApiError(payload, 'Unable to update seat role.'));
      setSuccess('Seat role updated.'); await fetchData();
    } catch (err: any) { setError(readableApiError(err, 'Unable to update seat role.')); }
    finally { setSaving(false); }
  }

  useEffect(() => {
    fetchData();
  }, []);

  async function handleInviteSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);
    setInviteUrl(null);
    try {
      const res = await fetch("/api/admin/seats/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(readableApiError(payload, `Unable to send invitation (${res.status})`));
      }

      setSuccess("Invitation sent successfully.");
      setInviteUrl(payload.invitationLink || null);
      if (payload.deliveryStatus === "failed") setSuccess("Invitation created; email delivery failed. Copy the link or resend it.");
      setForm({
        full_name: "",
        email: "",
        role: "operator",
        plant_ids: [],
        line_ids: [],
      });
      await fetchData();
      setModalOpen(false);
    } catch (err: any) {
      setError(readableApiError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleResendInvitation(invitationId: string) {
    setSaving(true); setError(null); setSuccess(null); setInviteUrl(null);
    try {
      const response = await fetch(`/api/admin/seats/invitations/${encodeURIComponent(invitationId)}/resend`, { method: "POST" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(readableApiError(payload, `Unable to resend invitation (${response.status})`));
      setInviteUrl(payload.invitationLink || null);
      setSuccess(payload.deliveryStatus === "sent" ? "Invitation resent successfully." : "Invitation link refreshed; email delivery failed. Copy the link and share it.");
      await fetchData();
    } catch (err: any) { setError(readableApiError(err, "Unable to resend invitation")); }
    finally { setSaving(false); }
  }

  async function copyInvitationLink() {
    if (!inviteUrl) return;
    try { await navigator.clipboard.writeText(inviteUrl); setSuccess("Invitation link copied."); }
    catch { setError("Could not copy the invitation link. Select and copy it manually."); }
  }

  async function handleDeactivateSeat(seatId: string) {
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/user/seats/${seatId}/deactivate`, {
        method: "POST",
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(readableApiError(payload, "Failed to deactivate seat"));
      }
      setSuccess("Seat deactivated.");
      await fetchData();
    } catch (err: any) {
      setError(readableApiError(err, "Unable to deactivate seat"));
    }
  }

  async function handleReactivateSeat(seat: SeatRow) {
    if (!seat.email) { setError('This seat has no email address. Send a new invitation to reactivate access.'); return; }
    setSaving(true); setError(null); setSuccess(null); setInviteUrl(null);
    try {
      const response = await fetch('/api/admin/seats/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        email: seat.email, full_name: seat.full_name || '', role: seat.role || 'operator',
        plant_ids: seat.assigned_plants.map((plant) => plant.id), line_ids: (seat.assigned_lines || []).map((line) => line.id),
      }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(readableApiError(payload, 'Unable to reactivate this seat.'));
      setInviteUrl(payload.invitationLink || null);
      setSuccess(payload.deliveryStatus === 'sent' ? 'A new invitation was sent. The user can accept it to reactivate access.' : 'A new invitation is ready. Copy the link and share it with the user.');
      await fetchData();
    } catch (err: any) { setError(readableApiError(err, 'Unable to reactivate this seat.')); }
    finally { setSaving(false); }
  }

  function togglePlantSelection(plantId: string) {
    setForm((prev) => {
      if (prev.plant_ids.includes(plantId)) {
        return {
          ...prev,
          plant_ids: prev.plant_ids.filter((id) => id !== plantId),
        };
      }
      return {
        ...prev,
        plant_ids: [...prev.plant_ids, plantId],
      };
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-3xl font-semibold">Seat Management</h1>
          <p className="text-sm text-gray-500">
            Manage company user seats, invite members, and map them to active plants.
          </p>
        </div>
        <Button
          onClick={() => setModalOpen(true)}
        >
          Invite User
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Allocated Seats</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.allocated}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Active Seats</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.active}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Remaining Seats</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-semibold">{summary.remaining}</p>
            <p className="mt-1 text-xs text-gray-500">
              {summary.pending} pending invite{summary.pending === 1 ? "" : "s"}.
            </p>
          </CardContent>
        </Card>
      </div>

      {summary.blocked && (
        <p className="text-sm text-rose-600">
          Seat invites blocked: {summary.reason || "quota_exceeded"}
        </p>
      )}
      {success && <p className="text-sm text-green-700">{success}</p>}
      {error && <p className="text-sm text-rose-700">{error}</p>}
      {inviteUrl && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          Invite link: <span className="font-mono break-all">{inviteUrl}</span>
          <Button className="ml-2" size="sm" variant="outline" onClick={() => void copyInvitationLink()}>Copy invitation link</Button>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Seats</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-gray-500">Loading seats...</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-gray-500">No seats yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-gray-400">
                  <tr>
                    <th className="px-2 py-2">Name</th>
                    <th className="px-2 py-2">Email</th>
                    <th className="px-2 py-2">Role</th>
                    <th className="px-2 py-2">Status</th>
                    <th className="px-2 py-2">Plants</th>
                    <th className="px-2 py-2">Production lines</th>
                    <th className="px-2 py-2">Invite</th>
                    <th className="px-2 py-2">Last activity</th>
                    <th className="px-2 py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((seat) => {
                    const targetAllowed = actorRole === 'company_admin' || (actorRole === 'plant_manager' && ['operator','line_supervisor'].includes(String(seat.role)));
                    const canAssign = targetAllowed && seat.user_id !== actorUserId && !['inactive','revoked','deactivated'].includes(String(seat.status));
                    const canReactivate = targetAllowed && ['inactive','revoked','deactivated'].includes(String(seat.status));
                    return (
                    <tr key={seat.id} className="border-t border-gray-100">
                      <td className="px-2 py-2">{seat.full_name || "-"}</td>
                      <td className="px-2 py-2">{seat.email || "-"}</td>
                      <td className="px-2 py-2">{actorRole === 'company_admin' ? <select aria-label={`Role for ${seat.email || seat.id}`} className="rounded border px-2 py-1" value={seat.role === 'admin' ? 'company_admin' : seat.role || 'operator'} disabled={saving || seat.user_id === actorUserId || ['inactive','revoked','deactivated'].includes(String(seat.status))} onChange={(event) => void updateSeatRole(seat.id, event.target.value)}><option value="company_admin">Company Admin</option><option value="plant_manager">Plant Manager</option><option value="line_supervisor">Line Supervisor</option><option value="operator">Operator</option><option value="auditor">Auditor</option><option value="viewer">Viewer</option></select> : actorRole === 'plant_manager' && ['operator','line_supervisor'].includes(String(seat.role)) ? <select aria-label={`Role for ${seat.email || seat.id}`} className="rounded border px-2 py-1" value={seat.role || 'operator'} disabled={saving || seat.user_id === actorUserId || ['inactive','revoked','deactivated'].includes(String(seat.status))} onChange={(event) => void updateSeatRole(seat.id, event.target.value)}><option value="operator">Operator</option><option value="line_supervisor">Line Supervisor</option></select> : <span>{seat.role === 'admin' ? 'Company Admin' : seat.role || '-'}</span>}</td>
                      <td className="px-2 py-2">{seat.status || '-'}</td>
                      <td className="px-2 py-2">
                        {seat.assigned_plants?.length
                          ? seat.assigned_plants.map((plant) => plant.name || plant.id).join(", ")
                          : "-"}
                        {canAssign && <div><Button size="sm" variant="outline" onClick={() => { setEditingPlantSeatId(editingPlantSeatId === seat.id ? '' : seat.id); setSelectedPlantIds(seat.assigned_plants.filter((plant) => ['active','pending'].includes(String(plant.assignment_status)) && plant.status === 'active').map((plant) => plant.id)); }}>Assign plants</Button></div>}
                        {editingPlantSeatId === seat.id && <div className="mt-2 min-w-48 space-y-1 rounded border p-2">{plants.map((plant) => <label key={plant.id} className="flex gap-2 text-xs"><input type="checkbox" checked={selectedPlantIds.includes(plant.id)} onChange={() => setSelectedPlantIds((old) => old.includes(plant.id) ? old.filter((id) => id !== plant.id) : [...old, plant.id])} />{plant.name}</label>)}<Button size="sm" disabled={saving} onClick={() => void saveSeatPlants(seat.id)}>Save plants</Button></div>}
                      </td>
                      <td className="px-2 py-2">
                        <div>{seat.assigned_lines?.length ? seat.assigned_lines.map((line) => `${line.name || line.id} (${seat.assigned_plants.find((plant) => plant.id === line.plant_id)?.name || 'assigned plant'})`).join(', ') : '-'}</div>
                        {canAssign && <Button size="sm" variant="outline" onClick={() => { const plantId = seat.assigned_plants.find((plant) => plant.status === 'active' && ['active','pending'].includes(String(plant.assignment_status)))?.id || ''; setEditingSeatId(editingSeatId === seat.id ? '' : seat.id); setSelectedLinePlantId(plantId); setSelectedLineIds((seat.assigned_lines || []).filter((line) => line.is_active && ['active','pending'].includes(String(line.assignment_status))).map((line) => line.id)); }}>Assign lines</Button>}
                        {editingSeatId === seat.id && <div className="mt-2 min-w-48 space-y-1 rounded border p-2"><label className="block text-xs font-medium" htmlFor={`line-plant-${seat.id}`}>Plant</label><select id={`line-plant-${seat.id}`} className="w-full rounded border px-2 py-1 text-xs" value={selectedLinePlantId} onChange={(event) => setSelectedLinePlantId(event.target.value)}><option value="">Select plant</option>{seat.assigned_plants.filter((plant) => plant.status === 'active').map((plant) => <option key={plant.id} value={plant.id}>{plant.name || plant.id}</option>)}</select>{lines.filter((line) => line.plant_id === selectedLinePlantId).map((line) => <label key={line.id} className={`flex gap-2 text-xs ${line.is_active ? '' : 'text-gray-400'}`}><input type="checkbox" disabled={!line.is_active} checked={selectedLineIds.includes(line.id)} onChange={() => setSelectedLineIds((old) => old.includes(line.id) ? old.filter((id) => id !== line.id) : [...old, line.id])} />{line.name} · {line.is_active ? 'Active' : 'Inactive'}</label>)}<Button size="sm" disabled={saving || !selectedLinePlantId} onClick={() => void saveSeatLines(seat.id)}>Save lines</Button></div>}
                      </td>
                      <td className="px-2 py-2">
                        {seat.invitation
                          ? `${seat.invitation.status}`
                          : "-"}
                        {canAssign && seat.status === "pending" && seat.invitation?.status === "pending" && <div className="mt-1"><Button size="sm" variant="outline" disabled={saving} onClick={() => void handleResendInvitation(seat.invitation!.id)}>Resend invitation</Button></div>}
                      </td>
                      <td className="px-2 py-2">{seat.last_activity ? new Date(seat.last_activity).toLocaleString() : '-'}</td>
                      <td className="px-2 py-2">
                        {canReactivate ? <Button size="sm" variant="outline" disabled={saving} onClick={() => void handleReactivateSeat(seat)}>Reactivate</Button> : canAssign ? (
                          <Button
                            variant="destructive"
                            disabled={saving || seat.role === 'company_admin' || seat.role === 'admin'}
                            onClick={() => void handleDeactivateSeat(seat.id)}
                            className="h-8 px-2 text-xs"
                          >
                            Deactivate
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">Invite User</h2>
              <button
                className="text-gray-500 hover:text-gray-800"
                onClick={() => setModalOpen(false)}
              >
                Close
              </button>
            </div>
            <form className="mt-6 space-y-4" onSubmit={handleInviteSubmit}>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Full Name</label>
                <Input
                  value={form.full_name}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, full_name: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Email</label>
                <Input
                  type="email"
                  required
                  value={form.email}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, email: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium text-gray-700">Role</label>
                <select
                  className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  value={form.role}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, role: event.target.value }))
                  }
                >
                  <option value="admin">Company Admin</option>
                  <option value="plant_manager">Plant Manager</option>
                  <option value="line_supervisor">Line Supervisor</option>
                  <option value="operator">Operator</option>
                  <option value="auditor">Auditor</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-gray-700">Plant assignment (optional)</label>
                <div className="max-h-40 overflow-y-auto rounded-md border border-gray-200 p-2">
                  {plants.length === 0 ? (
                    <p className="text-sm text-gray-500">No plants available. You can assign a plant later.</p>
                  ) : (
                    plants.map((plant) => (
                      <label key={plant.id} className="flex items-center gap-2 py-1 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedPlants.has(plant.id)}
                          onChange={() => togglePlantSelection(plant.id)}
                        />
                        <span>{plant.name}</span>
                        <span className="text-xs text-gray-400">({plant.id})</span>
                      </label>
                    ))
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-gray-700">Production-line assignment (optional)</label>
                <div className="max-h-40 overflow-y-auto rounded-md border border-gray-200 p-2">
                  {lines.filter((line) => form.plant_ids.includes(line.plant_id)).length === 0 ? (
                    <p className="text-sm text-gray-500">Select a plant with production lines, or assign a line later.</p>
                  ) : lines.filter((line) => form.plant_ids.includes(line.plant_id)).map((line) => (
                    <label key={line.id} className="flex items-center gap-2 py-1 text-sm">
                      <input type="checkbox" checked={form.line_ids.includes(line.id)} onChange={() => setForm((prev) => ({ ...prev, line_ids: prev.line_ids.includes(line.id) ? prev.line_ids.filter((id) => id !== line.id) : [...prev.line_ids, line.id] }))} />
                      <span>{line.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" type="button" onClick={() => setModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={saving}
                >
                  {saving ? "Sending..." : "Send Invite"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
