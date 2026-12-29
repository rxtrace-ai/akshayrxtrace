'use client';

import { useEffect, useState } from 'react';

type Plant = { id: string; name: string; plant_code?: string | null };
type Line = { id: string; plant_id: string; name: string; line_code?: string | null };
type ContextResponse = { company?: { id: string; name: string }; role?: string; plants?: Plant[]; lines?: Line[] };

const roleNames: Record<string, string> = {
  company_admin: 'Company Admin', plant_manager: 'Plant Manager', line_supervisor: 'Line Supervisor',
  operator: 'Operator', auditor: 'Auditor', viewer: 'Viewer',
};

export default function OperationalContextBar() {
  const [data, setData] = useState<ContextResponse | null>(null);
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/user/permissions/context', { cache: 'no-store' }).then((response) => response.json()).then((payload: ContextResponse) => {
      if (!active) return;
      setData(payload);
      const saved = localStorage.getItem('rxtrace:operational-context');
      if (saved) {
        try {
          const value = JSON.parse(saved) as { plant_id?: string; line_id?: string };
          const validPlant = payload.plants?.some((plant) => plant.id === value.plant_id) ? value.plant_id! : '';
          const validLine = payload.lines?.some((line) => line.id === value.line_id && line.plant_id === validPlant) ? value.line_id! : '';
          setPlantId(validPlant); setLineId(validLine);
        } catch { localStorage.removeItem('rxtrace:operational-context'); }
      }
    }).catch(() => undefined).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!data) return;
    localStorage.setItem('rxtrace:operational-context', JSON.stringify({ plant_id: plantId || null, line_id: lineId || null }));
  }, [data, plantId, lineId]);

  if (loading || !data?.company || !data.role) return null;
  const lines = (data.lines || []).filter((line) => line.plant_id === plantId);
  return <section aria-label="Current work area" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-teal-100 bg-white px-6 py-2 text-xs text-slate-700">
    <span><span className="font-medium">Company:</span> {data.company.name}</span>
    <span><span className="font-medium">Role:</span> {roleNames[data.role] || data.role}</span>
    <label className="flex items-center gap-1">Plant
      <select aria-label="Current plant" className="rounded border border-slate-300 bg-white px-2 py-1" value={plantId} onChange={(event) => { setPlantId(event.target.value); setLineId(''); }}>
        <option value="">Select plant</option>{(data.plants || []).map((plant) => <option key={plant.id} value={plant.id}>{plant.name}{plant.plant_code ? ` (${plant.plant_code})` : ''}</option>)}
      </select>
    </label>
    <label className="flex items-center gap-1">Production line
      <select aria-label="Current production line" className="rounded border border-slate-300 bg-white px-2 py-1" value={lineId} disabled={!plantId} onChange={(event) => setLineId(event.target.value)}>
        <option value="">Select line</option>{lines.map((line) => <option key={line.id} value={line.id}>{line.name}{line.line_code ? ` (${line.line_code})` : ''}</option>)}
      </select>
    </label>
  </section>;
}
