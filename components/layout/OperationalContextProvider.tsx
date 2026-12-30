'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { selectOperationalContext } from '@/lib/phase1/contextSelection';

export type OperationalPlant = { id: string; name: string; plant_code?: string | null };
export type OperationalLine = { id: string; plant_id: string; name: string; line_code?: string | null };
export type OperationalContextData = {
  company?: { id: string; name: string };
  role?: string;
  permissions?: string[];
  plants?: OperationalPlant[];
  lines?: OperationalLine[];
};

type OperationalContextValue = {
  data: OperationalContextData | null;
  plantId: string;
  lineId: string;
  plants: OperationalPlant[];
  lines: OperationalLine[];
  loading: boolean;
  error: string | null;
  setPlantId: (id: string) => void;
  setLineId: (id: string) => void;
};

const STORAGE_KEY = 'rxtrace:operational-context';
const OperationalContext = createContext<OperationalContextValue | null>(null);

export function OperationalContextProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<OperationalContextData | null>(null);
  const [plantId, setPlantIdState] = useState('');
  const [lineId, setLineIdState] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetch('/api/user/permissions/context', { cache: 'no-store' })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error?.message || 'Unable to load your work area.');
        return payload as OperationalContextData;
      })
      .then((payload) => {
        if (!active) return;
        const plants = payload.plants || [];
        const lines = payload.lines || [];
        let saved: { plant_id?: string | null; line_id?: string | null } = {};
        try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { localStorage.removeItem(STORAGE_KEY); }

        const { plantId: nextPlant, lineId: nextLine } = selectOperationalContext({ role: payload.role, plants, lines }, saved);
        setData(payload);
        setPlantIdState(nextPlant);
        setLineIdState(nextLine);
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ plant_id: nextPlant || null, line_id: nextLine || null })); } catch { /* Session context remains in memory. */ }
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load your work area.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const persist = useCallback((nextPlantId: string, nextLineId: string) => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ plant_id: nextPlantId || null, line_id: nextLineId || null })); } catch { /* Session context remains usable when storage is unavailable. */ }
  }, []);

  const changePlant = useCallback((id: string) => {
    const allowed = data?.plants?.some((plant) => plant.id === id);
    if (id && !allowed) return;
    const availableLines = (data?.lines || []).filter((line) => line.plant_id === id);
    const role = data?.role?.toLowerCase();
    const nextLine = availableLines.length === 1 ? availableLines[0].id : role === 'operator' ? availableLines[0]?.id || '' : '';
    setPlantIdState(id);
    setLineIdState(nextLine);
    persist(id, nextLine);
  }, [data, persist]);

  const changeLine = useCallback((id: string) => {
    const valid = !id || (data?.lines || []).some((line) => line.id === id && line.plant_id === plantId);
    if (!valid) return;
    setLineIdState(id);
    persist(plantId, id);
  }, [data, persist, plantId]);

  const lines = useMemo(() => (data?.lines || []).filter((line) => line.plant_id === plantId), [data?.lines, plantId]);
  const value = useMemo<OperationalContextValue>(() => ({
    data, plantId, lineId, plants: data?.plants || [], lines, loading, error,
    setPlantId: changePlant, setLineId: changeLine,
  }), [data, plantId, lineId, lines, loading, error, changePlant, changeLine]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue || !data) return;
    try {
        const saved = JSON.parse(event.newValue) as { plant_id?: string; line_id?: string };
        if (!data.plants?.some((plant) => plant.id === saved.plant_id)) return;
        setPlantIdState(saved.plant_id || '');
        setLineIdState((data.lines || []).some((line) => line.id === saved.line_id && line.plant_id === saved.plant_id) ? saved.line_id || '' : '');
      } catch { /* Ignore malformed changes from another tab. */ }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [data]);

  return <OperationalContext.Provider value={value}>{children}</OperationalContext.Provider>;
}

export function useOperationalContext() {
  const context = useContext(OperationalContext);
  if (!context) throw new Error('useOperationalContext must be used inside OperationalContextProvider.');
  return context;
}
