'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, CircleHelp, Cpu, LoaderCircle, RefreshCw, Router, ShieldCheck } from 'lucide-react';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';

type Device = {
  device_id: string;
  manufacturer: string;
  model: string;
  category: string;
  connection_type: string;
  firmware: string | null;
  supported_formats: string[];
  status: string;
  simulated?: boolean;
  last_seen_at: string | null;
  error_code: string | null;
  friendly_error: string | null;
};

type Agent = {
  id: string;
  name: string;
  status: string;
  health_status: string;
  last_seen_at: string | null;
  devices: Device[];
};
type PrinterDraft = {
  printer_name: string;
  brand: string;
  model: string;
  printer_type: string;
  connection_type: string;
  local_identifier: string;
  ip_address: string;
  port: string;
  baud_rate: string;
  protocol: string;
  supported_format: string;
};

const AGENT_BASE = 'http://127.0.0.1:17832';
const STATUS_LABELS: Record<string, string> = {
  online: 'Online', ready: 'Ready', busy: 'Busy', offline: 'Offline', error: 'Needs attention',
  model_protocol_required: 'Model protocol required', unknown: 'Not tested',
};

function displayTime(value: string | null) {
  if (!value) return 'Not reported';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? 'Not reported' : date.toLocaleString();
}

export default function HardwareIntegrationPage() {
  const { data, plantId, lineId, plants, lines, loading: contextLoading } = useOperationalContext();
  const [localStatus, setLocalStatus] = useState<Record<string, unknown> | null>(null);
  const [localDevices, setLocalDevices] = useState<Device[]>([]);
  const [cloudAgents, setCloudAgents] = useState<Agent[]>([]);
  const [printerProfiles, setPrinterProfiles] = useState<Record<string, unknown>[]>([]);
  const [printerDraft, setPrinterDraft] = useState<PrinterDraft>({ printer_name: '', brand: '', model: '', printer_type: 'label', connection_type: 'ethernet', local_identifier: '', ip_address: '', port: '9100', baud_rate: '9600', protocol: '', supported_format: 'ZPL' });
  const [pairingCode, setPairingCode] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const selectedPlant = plants.find((plant) => plant.id === plantId);
  const selectedLine = lines.find((line) => line.id === lineId);
  const canManage = Boolean(data?.permissions?.includes('print.manage'));
  const scopeQuery = useMemo(() => {
    const query = new URLSearchParams();
    if (plantId) query.set('plant_id', plantId);
    if (lineId) query.set('production_line_id', lineId);
    return query.toString();
  }, [plantId, lineId]);

  const refresh = useCallback(async () => {
    setError('');
    const localResult = await fetch(`${AGENT_BASE}/api/status`, { cache: 'no-store' })
      .then(async (response) => response.ok ? await response.json() : null)
      .catch(() => null);
    if (localResult) {
      setLocalStatus(localResult);
      const discovery = await fetch(`${AGENT_BASE}/api/devices`, { cache: 'no-store' })
        .then(async (response) => response.ok ? await response.json() : { items: [] })
        .catch(() => ({ items: [] }));
      setLocalDevices(Array.isArray(discovery.items) ? discovery.items : []);
    } else {
      setLocalStatus(null);
      setLocalDevices([]);
    }
    try {
      const [agentResponse, printerResponse] = await Promise.all([
        fetch(`/api/line-agents${scopeQuery ? `?${scopeQuery}` : ''}`, { cache: 'no-store' }),
        fetch('/api/print/printers', { cache: 'no-store' }),
      ]);
      const [body, printerBody] = await Promise.all([agentResponse.json(), printerResponse.json()]);
      if (!agentResponse.ok) throw new Error(body.error || 'Could not load paired line agents.');
      if (!printerResponse.ok) throw new Error(printerBody.error || 'Could not load printer profiles.');
      setCloudAgents(Array.isArray(body.items) ? body.items : []);
      setPrinterProfiles(Array.isArray(printerBody.items) ? printerBody.items.filter((item: Record<string, unknown>) => item.plant_id === plantId && item.production_line_id === lineId) : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load paired line agents.');
    }
  }, [lineId, plantId, scopeQuery]);

  useEffect(() => {
    if (!contextLoading) void refresh();
  }, [contextLoading, refresh]);

  async function createPairingCode() {
    setBusy(true); setMessage(''); setError('');
    try {
      if (!plantId || !lineId) throw new Error('Select a plant and production line before pairing a local agent.');
      const response = await fetch('/api/line-agents/pairing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plant_id: plantId, production_line_id: lineId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not create a pairing code.');
      setPairingCode(body.pairing_code);
      setExpiresAt(body.expires_at);
      setMessage('Pairing code created. It can be used once and expires in ten minutes.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create a pairing code.');
    } finally { setBusy(false); }
  }

  async function pairLocalAgent() {
    setBusy(true); setMessage(''); setError('');
    try {
      if (!pairingCode) throw new Error('Create a pairing code first.');
      const response = await fetch(`${AGENT_BASE}/api/pair`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairing_code: pairingCode, cloud_url: window.location.origin, agent_name: 'RxTrace Local Line Agent' }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Pairing did not complete.');
      setPairingCode(''); setExpiresAt('');
      setMessage('Local Line Agent paired. Its token stays on this workstation.');
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Pairing did not complete.');
    } finally { setBusy(false); }
  }

  async function discoverDevices() {
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch(`${AGENT_BASE}/api/devices/discover`, { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Device discovery failed.');
      setLocalDevices(Array.isArray(body.items) ? body.items : []);
      setMessage(`Discovery finished. ${body.items?.length || 0} device(s) found; available devices and statuses are shown below.`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Device discovery failed.');
    } finally { setBusy(false); }
  }

  async function savePrinterProfile() {
    setBusy(true); setMessage(''); setError('');
    try {
      if (!canManage) throw new Error('Printer management permission is required to save a printer profile.');
      if (!printerDraft.printer_name.trim() || !plantId || !lineId) throw new Error('Enter a printer name and select a plant and production line.');
      const modelAdapterRequired = ['cij', 'tij'].includes(printerDraft.printer_type);
      let connectionTested = false;
      if (!modelAdapterRequired) {
        const testResponse = await fetch(`${AGENT_BASE}/api/test-connection`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ connection_type: printerDraft.connection_type, printer_name: printerDraft.printer_name, local_identifier: printerDraft.local_identifier, ip_address: printerDraft.ip_address, port: Number(printerDraft.port), baud_rate: Number(printerDraft.baud_rate) }),
        });
        const testBody = await testResponse.json().catch(() => ({}));
        if (!testResponse.ok || testBody.connected !== true) throw new Error(testBody.message || 'Printer connection test failed. Check the selected queue or connection details.');
        connectionTested = true;
      }
      const response = await fetch('/api/print/printers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...printerDraft, plant_id: plantId, production_line_id: lineId, supported_formats: [printerDraft.supported_format.toLowerCase()], connection_tested: connectionTested, confirmed: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save printer profile.');
      if (modelAdapterRequired && localStatus) {
        await fetch(`${AGENT_BASE}/api/devices`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: result.item?.device_id || `printer-profile:${result.item?.id}`, category: 'printer', manufacturer: printerDraft.brand, model: printerDraft.model, printer_type: printerDraft.printer_type, adapter_type: printerDraft.printer_type, protocol: printerDraft.protocol, connection_type: printerDraft.connection_type, supported_formats: [printerDraft.supported_format.toLowerCase()] }),
        }).catch(() => null);
      }
      setMessage(modelAdapterRequired ? 'Printer profile saved. Model protocol required; manual file output is available until a model-specific adapter is installed.' : 'Printer connection test passed and the profile was saved.');
      setPrinterDraft((current) => ({ ...current, printer_name: '' }));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save printer profile.');
    } finally { setBusy(false); }
  }

  async function unpairAgent(agent: Agent) {
    if (!canManage || !window.confirm(`Disable ${agent.name} and remove its pairing from this workstation?`)) return;
    setBusy(true); setMessage(''); setError('');
    try {
      const isThisWorkstation = String(localStatus?.agent_id || '') === agent.id;
      if (isThisWorkstation) {
        const syncResponse = await fetch(`${AGENT_BASE}/api/sync`, { method: 'POST' });
        const syncBody = await syncResponse.json().catch(() => ({}));
        if (!syncResponse.ok || syncBody.queued_events) throw new Error(syncBody.error || 'Sync pending local events before unpairing.');
      }
      const response = await fetch('/api/line-agents', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not disable this agent.');
      if (isThisWorkstation) {
        const localResponse = await fetch(`${AGENT_BASE}/api/unpair`, { method: 'POST' });
        if (!localResponse.ok) throw new Error('Cloud access was disabled. Restart the local agent to clear this workstation pairing.');
      }
      setMessage(`${agent.name} was unpaired. Generate a new one-time code to pair it again.`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not unpair this agent.');
    } finally { setBusy(false); }
  }

  const scopedAgents = cloudAgents.filter((agent) => agent.status === 'active');

  return <div className="mx-auto max-w-6xl space-y-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-3xl font-semibold text-slate-900">Hardware Integration</h1><p className="mt-1 text-sm text-slate-600">Pair a local line computer, discover devices, and review line-scoped health.</p></div>
      <button type="button" onClick={() => void refresh()} disabled={busy || contextLoading} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50"><RefreshCw className="h-4 w-4" /> Refresh</button>
    </header>

    <section className="rounded-xl border border-teal-200 bg-teal-50 p-4">
      <div className="flex items-center gap-2 font-semibold text-teal-950"><ShieldCheck className="h-5 w-5" /> Current work area</div>
      <p className="mt-2 text-sm text-teal-900">{data?.company?.name || 'Company'} · {selectedPlant?.name || 'Select a plant'} · {selectedLine?.name || 'Select a production line'}</p>
      {!plantId || !lineId ? <p className="mt-2 text-sm text-amber-800">Choose a plant and production line in the work area bar before discovering or pairing hardware.</p> : null}
    </section>

    {error ? <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div> : null}
    {message ? <div role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{message}</div> : null}

    <section className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Router className="h-5 w-5 text-teal-700" /> Local Line Agent</h2>
        {localStatus ? <div className="mt-3 space-y-1 text-sm text-slate-700">
          <p>Agent status: <strong>{localStatus.paired ? 'Paired' : 'Running, not paired'}</strong></p>
          <p>Cloud synchronization: <strong>{String(localStatus.cloud_status || 'unknown')}</strong></p>
          <p>Events waiting to sync: <strong>{String(localStatus.queued_events ?? 0)}</strong></p>
          {localStatus.paired ? <p className="text-xs text-slate-500">This workstation is assigned to the line stored during pairing.</p> : null}
        </div> : <p className="mt-3 text-sm text-amber-800">The Local Line Agent is not reachable on this workstation. Start it with <code>npm run line-agent</code> or install it as a Windows service.</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {canManage ? <button type="button" onClick={() => void createPairingCode()} disabled={busy || !localStatus || !plantId || !lineId} className="rounded-md bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Create one-time pairing code</button> : null}
          <button type="button" onClick={() => void discoverDevices()} disabled={busy || !localStatus} className="rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50">Discover local devices</button>
        </div>
        {!canManage ? <p className="mt-3 text-xs text-slate-500">Your role can view operational hardware status. Pairing requires printer management permission.</p> : null}
        {pairingCode ? <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">One-time code · expires {displayTime(expiresAt)}</p>
          <code className="mt-2 block break-all rounded bg-white p-2 text-xs text-slate-800">{pairingCode}</code>
          <button type="button" onClick={() => void pairLocalAgent()} disabled={busy || !localStatus} className="mt-3 rounded-md bg-amber-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Pair this workstation</button>
        </div> : null}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Cpu className="h-5 w-5 text-teal-700" /> Paired agents for this line</h2>
        {scopedAgents.length ? <div className="mt-3 space-y-3">{scopedAgents.map((agent) => <article key={agent.id} className="rounded-lg border border-slate-200 p-3">
          <div className="flex items-center justify-between gap-2"><strong>{agent.name}</strong><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{STATUS_LABELS[agent.health_status] || agent.health_status}</span></div>
          <p className="mt-1 text-xs text-slate-500">Last agent contact: {displayTime(agent.last_seen_at)}</p>
          <p className="mt-1 text-xs text-slate-600">{agent.devices.length} device(s) reported</p>
          {canManage ? <button type="button" onClick={() => void unpairAgent(agent)} disabled={busy} className="mt-2 text-xs font-semibold text-red-700 hover:underline disabled:opacity-50">Unpair agent</button> : null}
        </article>)}</div> : <p className="mt-3 text-sm text-slate-600">No paired agent is reported for the selected line yet.</p>}
      </div>
    </section>

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Printer setup</h2>
      <p className="mt-1 text-sm text-slate-600">Add a queue or model-specific placeholder to this plant and line. CIJ and TIJ profiles stay untested until a matching adapter is available.</p>
      {!canManage ? <p className="mt-3 text-sm text-slate-500">Your role can view printer profiles but cannot change printer configuration.</p> : <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs font-medium text-slate-700">Printer name<input aria-label="Printer name" value={printerDraft.printer_name} onChange={(event) => setPrinterDraft({ ...printerDraft, printer_name: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Manufacturer<input aria-label="Manufacturer" value={printerDraft.brand} onChange={(event) => setPrinterDraft({ ...printerDraft, brand: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Model<input aria-label="Model" value={printerDraft.model} onChange={(event) => setPrinterDraft({ ...printerDraft, model: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Printer type<select aria-label="Printer type" value={printerDraft.printer_type} onChange={(event) => setPrinterDraft({ ...printerDraft, printer_type: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"><option value="label">Label printer</option><option value="windows">Windows printer queue</option><option value="network">Network printer</option><option value="cij">CIJ printer</option><option value="tij">TIJ printer</option><option value="print_and_apply">Print-and-apply</option></select></label>
        <label className="text-xs font-medium text-slate-700">Connection type<select aria-label="Connection type" value={printerDraft.connection_type} onChange={(event) => setPrinterDraft({ ...printerDraft, connection_type: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"><option value="windows">Windows queue</option><option value="usb">USB / mapped queue</option><option value="ethernet">TCP/IP</option><option value="rs232">Serial / RS-232</option></select></label>
        <label className="text-xs font-medium text-slate-700">Windows queue or USB identifier<input aria-label="Windows queue or USB identifier" value={printerDraft.local_identifier} onChange={(event) => setPrinterDraft({ ...printerDraft, local_identifier: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">IP address<input aria-label="IP address" value={printerDraft.ip_address} onChange={(event) => setPrinterDraft({ ...printerDraft, ip_address: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Port<input aria-label="Port" value={printerDraft.port} onChange={(event) => setPrinterDraft({ ...printerDraft, port: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Serial / COM baud rate<input aria-label="Serial baud rate" value={printerDraft.baud_rate} onChange={(event) => setPrinterDraft({ ...printerDraft, baud_rate: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Protocol<input aria-label="Printer protocol" value={printerDraft.protocol} onChange={(event) => setPrinterDraft({ ...printerDraft, protocol: event.target.value })} placeholder="Model protocol, if known" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="text-xs font-medium text-slate-700">Supported output<select aria-label="Supported output format" value={printerDraft.supported_format} onChange={(event) => setPrinterDraft({ ...printerDraft, supported_format: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">{['PDF','PNG','ZPL','EPL','TXT','CSV'].map((format) => <option key={format} value={format}>{format}</option>)}</select></label>
        <div className="flex items-end"><button type="button" onClick={() => void savePrinterProfile()} disabled={busy || !plantId || !lineId} className="w-full rounded-md bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{['cij','tij'].includes(printerDraft.printer_type) ? 'Save protocol-required profile' : 'Test connection and save'}</button></div>
      </div>}
      {printerProfiles.length ? <div className="mt-4 space-y-2">{printerProfiles.map((profile) => <div key={String(profile.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 text-sm"><span><strong>{String(profile.printer_name)}</strong> · {String(profile.model || profile.connection_type)} · {String(profile.last_connection_status || 'unknown')}</span>{['cij','tij'].includes(String(profile.printer_type)) ? <span className="text-amber-800">Model protocol required</span> : null}</div>)}</div> : null}
    </section>

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Device inventory</h2>
      {localDevices.length ? <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{localDevices.map((device) => <article key={device.device_id} className="rounded-lg border border-slate-200 p-3">
        <div className="flex items-start justify-between gap-2"><div><p className="font-semibold capitalize text-slate-900">{device.category.replace(/_/g, ' ')}{device.simulated ? ' · Simulator' : ''}</p><p className="mt-0.5 text-sm text-slate-700">{device.manufacturer} · {device.model}</p></div><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{STATUS_LABELS[device.status] || device.status}</span></div>
        <p className="mt-2 text-xs text-slate-500">{device.connection_type} · Last seen {displayTime(device.last_seen_at)}</p>
        {device.friendly_error ? <p className="mt-2 flex items-start gap-1 text-xs text-amber-800"><CircleHelp className="h-3.5 w-3.5 shrink-0" />{device.friendly_error}</p> : null}
        {device.supported_formats.length ? <p className="mt-2 text-xs text-slate-500">Formats: {device.supported_formats.join(', ').toUpperCase()}</p> : null}
      </article>)}</div> : <div className="mt-3 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">{localStatus ? 'No printers or configured devices were discovered. You can still download print files and use generic adapters when hardware details are available.' : 'Start the Local Line Agent on the production computer, then refresh this page.'}</div>}
    </section>

    <section className="grid gap-4 md:grid-cols-3">
      {[
        ['Manual', 'Download PDF, PNG, ZPL, EPL, TXT or CSV. The operator prints and scans the applied code.'],
        ['Semi-automatic', 'The local agent sends loaded jobs to supported queues and records print and scan events.'],
        ['Fully connected', 'Use model-specific PLC, sensor and reject adapters after the customer provides protocol details.'],
      ].map(([title, text]) => <article key={title} className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">{title}</h3><p className="mt-2 text-sm text-slate-600">{text}</p></article>)}
    </section>
    {busy ? <p className="flex items-center gap-2 text-xs text-slate-500"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />Working with the local agent or cloud service…</p> : null}
  </div>;
}
