'use client';

import { useState } from 'react';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';

const roleNames: Record<string, string> = {
  company_admin: 'Company Admin', plant_manager: 'Plant Manager', line_supervisor: 'Line Supervisor',
  operator: 'Operator', auditor: 'Auditor', viewer: 'Viewer',
};

export default function OperationalContextBar() {
  const { data, plantId, lineId, plants, lines, loading, error, setPlantId, setLineId } = useOperationalContext();
  const [editing, setEditing] = useState(false);
  if (loading) return <section aria-label="Current work area" className="border-b border-teal-100 bg-white px-6 py-2 text-xs text-slate-500">Loading your work area…</section>;
  if (error || !data?.company || !data.role) return <section aria-label="Current work area" role="status" className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-xs text-amber-800">{error || 'Your work area is unavailable. Refresh to try again.'}</section>;

  const plant = plants.find((item) => item.id === plantId);
  const line = lines.find((item) => item.id === lineId);
  const role = data.role.toLowerCase();
  const plantRequired = plants.length > 0;
  const lineRequired = Boolean(plant && lines.length > 0);
  const noContextMessage = !plantRequired
    ? 'No active plant is assigned to your account.'
    : !plant
      ? 'Select a plant to continue.'
      : !line && lineRequired
        ? role === 'operator' ? 'No active production line is assigned to your account.' : 'Select a production line to continue.'
        : !lines.length ? 'No active production line is assigned to your account.' : '';

  return <section aria-label="Current work area" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-teal-100 bg-white px-6 py-2 text-xs text-slate-700">
    <span><span className="font-medium">Company:</span> {data.company.name}</span>
    <span><span className="font-medium">Plant:</span> {plant?.name || 'Not selected'}</span>
    <span><span className="font-medium">Production line:</span> {line?.name || 'Not selected'}</span>
    <span><span className="font-medium">Role:</span> {roleNames[role] || data.role}</span>
    <button type="button" className="rounded border border-slate-300 px-2 py-1 font-medium text-teal-800 hover:bg-teal-50" aria-expanded={editing} onClick={() => setEditing((current) => !current)}>
      {editing ? 'Done' : 'Change context'}
    </button>
    {editing ? <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-1">Plant
        <select aria-label="Current plant" className="rounded border border-slate-300 bg-white px-2 py-1" value={plantId} disabled={role === 'operator'} onChange={(event) => setPlantId(event.target.value)}>
          <option value="">Select plant</option>{plants.map((item) => <option key={item.id} value={item.id}>{item.name}{item.plant_code ? ` (${item.plant_code})` : ''}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-1">Production line
        <select aria-label="Current production line" className="rounded border border-slate-300 bg-white px-2 py-1" value={lineId} disabled={!plantId || role === 'operator' || lines.length <= 1} onChange={(event) => setLineId(event.target.value)}>
          <option value="">Select line</option>{lines.map((item) => <option key={item.id} value={item.id}>{item.name}{item.line_code ? ` (${item.line_code})` : ''}</option>)}
        </select>
      </label>
    </div> : null}
    {noContextMessage ? <p role="status" className="w-full text-amber-700">{noContextMessage}</p> : null}
  </section>;
}
