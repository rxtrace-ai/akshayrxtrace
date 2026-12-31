'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Cpu, Download, LoaderCircle, RefreshCw, Router, ShieldCheck, Wrench } from 'lucide-react';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';

type Device = {
  device_id: string;
  name?: string;
  manufacturer: string;
  model: string;
  category: string;
  connection_type: string;
  firmware: string | null;
  supported_formats: string[];
  status: string;
  simulated?: boolean;
  detected?: boolean;
  configured?: boolean;
  connected?: boolean;
  enabled?: boolean;
  protocol?: string | null;
  parameters?: Record<string, unknown>;
  connection_details?: Record<string, unknown>;
  last_seen_at: string | null;
  last_test_at?: string | null;
  error_code: string | null;
  friendly_error: string | null;
  details?: Record<string, unknown>;
};
type Agent = { id: string; name: string; status: string; health_status: string; last_seen_at: string | null; devices: Device[] };
type WindowsAgentRelease = { available: true; installerVersion: string; agentVersion: string; nodeVersion: string; minimumWindows: string; fileName: string; sizeBytes: number; sha256: string; downloadUrl: string };
type PrinterDraft = { printer_name: string; brand: string; model: string; printer_type: string; connection_type: string; local_identifier: string; ip_address: string; port: string; baud_rate: string; protocol: string; supported_format: string };
type DeviceDraft = {
  device_id?: string;
  name: string;
  category: string;
  manufacturer: string;
  model: string;
  connection_type: string;
  ip_address: string;
  port: string;
  usb_identifier: string;
  com_port: string;
  baud_rate: string;
  protocol: string;
  printer_type: string;
  supported_formats: string;
  parameters: Record<string, string>;
};

const AGENT_BASE = 'http://127.0.0.1:17832';
const CATEGORIES = ['printer', 'scanner', 'plc', 'sensor', 'encoder', 'rejector', 'hmi', 'gateway'];
const CATEGORY_PARAMETERS: Record<string, Array<{ key: string; label: string; placeholder: string }>> = {
  printer: [{ key: 'print_mode', label: 'Print mode / application', placeholder: 'e.g. label, coding, print-and-apply' }, { key: 'media_or_ink', label: 'Media or ink details', placeholder: 'Applicable media / ink' }],
  scanner: [{ key: 'symbologies', label: 'Barcode symbologies', placeholder: 'e.g. Code 128, Data Matrix, GS1' }, { key: 'interface_mode', label: 'Scanner interface mode', placeholder: 'e.g. keyboard wedge, serial' }],
  plc: [{ key: 'station_address', label: 'Station / unit address', placeholder: 'PLC station address' }, { key: 'rack_slot', label: 'Rack and slot', placeholder: 'e.g. rack 0, slot 1' }],
  sensor: [{ key: 'signal_type', label: 'Signal type', placeholder: 'e.g. photoelectric, digital input' }, { key: 'input_address', label: 'Input address', placeholder: 'Model-specific input address' }],
  encoder: [{ key: 'pulses_per_revolution', label: 'Pulses per revolution', placeholder: 'PPR' }, { key: 'channel', label: 'Channel / axis', placeholder: 'Channel or axis identifier' }],
  rejector: [{ key: 'output_address', label: 'Output address', placeholder: 'Model-specific output address' }, { key: 'actuation_ms', label: 'Actuation time (ms)', placeholder: 'Configured by plant controls team' }],
  hmi: [{ key: 'panel_id', label: 'Panel identifier', placeholder: 'Panel / station name' }, { key: 'runtime', label: 'Runtime / project', placeholder: 'HMI runtime or project name' }],
  gateway: [{ key: 'unit_id', label: 'Unit identifier', placeholder: 'Gateway unit ID' }, { key: 'network_segment', label: 'Network segment', placeholder: 'Approved plant network segment' }],
};
const PARAMETER_HELP: Record<string, string> = {
  printer: 'CIJ and TIJ printers remain marked Model protocol required until a model-specific adapter is available.',
  scanner: 'Scanner discovery does not read barcodes. A model-specific scan adapter is required for automatic input.',
  plc: 'Configuration stores addresses only. No PLC reads or writes are issued during discovery or setup.',
  sensor: 'Configuration stores input details only. No sensor polling begins without a supported adapter.',
  encoder: 'Configuration stores encoder details only. No counts are read during discovery.',
  rejector: 'Rejector setup never actuates the mechanism. A supported adapter is required before control.',
  hmi: 'HMI setup records panel details only. It does not connect to or control the panel.',
  gateway: 'Only model-specific gateway protocols can establish device-level support.',
};
const DEFAULT_PRINTER: PrinterDraft = { printer_name: '', brand: '', model: '', printer_type: 'label', connection_type: 'windows', local_identifier: '', ip_address: '', port: '9100', baud_rate: '9600', protocol: '', supported_format: 'ZPL' };
const DEFAULT_DEVICE: DeviceDraft = { name: '', category: 'printer', manufacturer: '', model: '', connection_type: 'windows', ip_address: '', port: '9100', usb_identifier: '', com_port: '', baud_rate: '9600', protocol: '', printer_type: 'label', supported_formats: 'ZPL', parameters: {} };

function displayTime(value: string | null | undefined) {
  if (!value) return 'Not reported';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? 'Not reported' : date.toLocaleString();
}
function bodyError(body: any, fallback: string) {
  if (typeof body?.error === 'string') return body.error;
  if (typeof body?.error?.message === 'string') return body.error.message;
  return fallback;
}
function deviceState(device: Device) {
  if (device.enabled === false || device.error_code === 'DEVICE_DISABLED') return 'Disabled';
  if (device.error_code === 'MODEL_PROTOCOL_REQUIRED' || device.status === 'model_protocol_required') return 'Model protocol required';
  if (device.connected === true) return 'Connected';
  if (device.detected && !device.configured) return 'Detected · not configured';
  if (device.error_code === 'ADAPTER_NOT_CONFIGURED' || device.error_code === 'NOT_CONFIGURED' || device.status === 'unknown') return 'Not configured';
  if (device.status === 'error') return 'Connection check failed';
  return 'Not connected';
}

export default function HardwareIntegrationPage() {
  const { data, plantId, lineId, plants, lines, loading: contextLoading } = useOperationalContext();
  const [localStatus, setLocalStatus] = useState<Record<string, any> | null>(null);
  const [windowsRelease, setWindowsRelease] = useState<WindowsAgentRelease | null>(null);
  const [localDevices, setLocalDevices] = useState<Device[]>([]);
  const [cloudAgents, setCloudAgents] = useState<Agent[]>([]);
  const [printerProfiles, setPrinterProfiles] = useState<Record<string, any>[]>([]);
  const [deviceDraft, setDeviceDraft] = useState<DeviceDraft>(DEFAULT_DEVICE);
  const [editingDeviceId, setEditingDeviceId] = useState('');
  const [editingProfileId, setEditingProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [diagnosticRequestId, setDiagnosticRequestId] = useState('');
  const [adminTroubleshooting, setAdminTroubleshooting] = useState(false);
  const discoveredOnConnection = useRef('');
  const selectedPlant = plants.find((plant) => plant.id === plantId);
  const selectedLine = lines.find((line) => line.id === lineId);
  const canManage = Boolean(data?.permissions?.includes('print.manage'));
  const isAdmin = data?.role === 'company_admin';
  const companyId = data?.company?.id || '';
  const scopeQuery = useMemo(() => {
    const query = new URLSearchParams();
    if (plantId) query.set('plant_id', plantId);
    if (lineId) query.set('production_line_id', lineId);
    return query.toString();
  }, [plantId, lineId]);
  const pairedScopeMatches = Boolean(localStatus?.paired && localStatus.company_id === companyId && localStatus.plant_id === plantId && localStatus.production_line_id === lineId);

  const refresh = useCallback(async () => {
    setError('');
    const localResult = await fetch(`${AGENT_BASE}/api/status`, { cache: 'no-store' }).then(async (response) => response.ok ? await response.json() : null).catch(() => null);
    if (localResult) {
      setLocalStatus(localResult);
      const key = localResult.paired ? String(localResult.agent_id || 'paired-agent') : 'running-unpaired';
      const shouldAutoDiscover = discoveredOnConnection.current !== key;
      discoveredOnConnection.current = key;
      const path = shouldAutoDiscover ? '/api/devices/discover' : '/api/devices';
      const discovery = await fetch(`${AGENT_BASE}${path}`, { method: shouldAutoDiscover ? 'POST' : 'GET', cache: 'no-store' }).then(async (response) => response.ok ? await response.json() : { items: [] }).catch(() => ({ items: [] }));
      setLocalDevices(Array.isArray(discovery.items) ? discovery.items : []);
    } else {
      setLocalStatus(null);
      setLocalDevices([]);
      discoveredOnConnection.current = '';
    }
    try {
      const [agentResponse, printerResponse] = await Promise.all([
        fetch(`/api/line-agents${scopeQuery ? `?${scopeQuery}` : ''}`, { cache: 'no-store' }),
        fetch('/api/print/printers?include_inactive=true', { cache: 'no-store' }),
      ]);
      const [body, printerBody] = await Promise.all([agentResponse.json(), printerResponse.json()]);
      if (!agentResponse.ok) throw new Error(bodyError(body, 'Could not load paired line agents.'));
      if (!printerResponse.ok) throw new Error(bodyError(printerBody, 'Could not load printer profiles.'));
      setCloudAgents(Array.isArray(body.items) ? body.items : []);
      setPrinterProfiles(Array.isArray(printerBody.items) ? printerBody.items.filter((item: Record<string, any>) => item.plant_id === plantId && item.production_line_id === lineId) : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load hardware configuration.');
    }
  }, [lineId, plantId, scopeQuery]);

  useEffect(() => { if (!contextLoading) void refresh(); }, [contextLoading, refresh]);
  useEffect(() => {
    let active = true;
    void fetch('/api/line-agent/releases/windows', { cache: 'no-store' })
      .then(async (response) => response.ok ? await response.json() : { available: false })
      .then((result) => { if (active && result.available === true) setWindowsRelease(result as WindowsAgentRelease); })
      .catch(() => { if (active) setWindowsRelease(null); });
    return () => { active = false; };
  }, []);

  async function parseResponse(response: Response, fallback: string) {
    const body = await response.json().catch(() => ({}));
    const requestId = body?.request_id || body?.error?.request_id || response.headers.get('x-request-id');
    if (requestId) setDiagnosticRequestId(String(requestId));
    if (!response.ok) throw new Error(bodyError(body, fallback));
    return body;
  }

  async function connectAgent() {
    setBusy(true); setMessage(''); setError(''); setDiagnosticRequestId('');
    try {
      if (!localStatus) {
        await refresh();
        throw new Error('The Local Line Agent is not running on this computer. Install it on the production line computer, then choose Connect Agent again.');
      }
      if (!canManage) throw new Error('Your role can view hardware status but cannot pair or configure production devices.');
      if (!plantId || !lineId) throw new Error('Select a plant and production line before connecting this agent.');
      if (localStatus.paired) {
        if (!pairedScopeMatches) throw new Error('This agent is paired to a different company, plant, or line. Reconnect it from its paired work area.');
        setMessage('This Local Line Agent is connected to the selected line.');
        await refresh();
        return;
      }
      const pairing = await parseResponse(await fetch('/api/line-agents/pairing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plant_id: plantId, production_line_id: lineId }),
      }), 'Could not create a one-time pairing credential.');
      const code = String(pairing.pairing_code || '');
      if (!code) throw new Error('The pairing service did not return a one-time code.');
      setPairingCode(code);
      await parseResponse(await fetch(`${AGENT_BASE}/api/pair`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairing_code: code, cloud_url: window.location.origin, agent_name: 'RxTrace Local Line Agent' }),
      }), 'Agent pairing did not complete. Check internet access and retry.');
      setPairingCode('');
      setMessage('Agent connected to the selected company, plant, and line.');
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not connect the Local Line Agent.');
    } finally { setBusy(false); }
  }

  async function reconnectAgent() {
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch(`${AGENT_BASE}/api/sync`, { method: 'POST' });
      const body = await parseResponse(response, 'The agent could not synchronize its pending events.');
      setMessage(Number(body.queued_events || 0) ? `${body.queued_events} event(s) remain queued and will retry automatically.` : 'Agent and cloud synchronization are reachable.');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not reconnect the agent.'); }
    finally { setBusy(false); }
  }

  function beginDeviceEdit(device: Device) {
    const details = device.connection_details || {};
    const parameters = device.parameters || {};
    setEditingProfileId('');
    setEditingDeviceId(device.device_id);
    setDeviceDraft({
      device_id: device.device_id, name: device.name || `${device.manufacturer} ${device.model}`.trim(), category: device.category,
      manufacturer: device.manufacturer === 'Unknown manufacturer' ? '' : device.manufacturer, model: device.model,
      connection_type: device.connection_type || 'ethernet', ip_address: String(details.ip_address || ''), port: String(details.port || '9100'),
      usb_identifier: String(details.usb_identifier || details.local_identifier || ''), com_port: String(details.com_port || (device.connection_type === 'rs232' ? details.local_identifier || '' : '')),
      baud_rate: String(details.baud_rate || '9600'), protocol: device.protocol || '', printer_type: String((device as any).printer_type || 'label'),
      supported_formats: (device.supported_formats || []).join(',').toUpperCase(),
      parameters: Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, String(value ?? '')])),
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function beginDetectedDeviceConfigure(device: Device) {
    const details = device.connection_details || {};
    setEditingProfileId('');
    setEditingDeviceId('');
    setDeviceDraft({ ...DEFAULT_DEVICE, name: device.name || device.device_id.replace(/^windows:/, ''), category: device.category, manufacturer: device.manufacturer, model: device.model, connection_type: 'windows', usb_identifier: String(details.local_identifier || ''), printer_type: 'windows', supported_formats: 'PDF,TXT' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function beginPrinterEdit(profile: Record<string, any>) {
    setEditingDeviceId('');
    setEditingProfileId(String(profile.id));
    setDeviceDraft({
      device_id: String(profile.device_id || profile.id), name: String(profile.printer_name || ''), category: 'printer',
      manufacturer: String(profile.brand || ''), model: String(profile.model || ''), connection_type: String(profile.connection_type || 'windows'),
      ip_address: String(profile.ip_address || ''), port: String(profile.port || '9100'), usb_identifier: String(profile.local_identifier || profile.usb_identifier || ''),
      com_port: String(profile.connection_type === 'rs232' ? profile.local_identifier || '' : ''), baud_rate: String(profile.baud_rate || '9600'),
      protocol: String(profile.protocol || ''), printer_type: String(profile.printer_type || 'label'), supported_formats: (profile.supported_formats || []).join(',').toUpperCase(), parameters: {},
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function safePrinterTest(draft: DeviceDraft) {
    const localIdentifier = draft.connection_type === 'rs232' ? draft.com_port : draft.usb_identifier;
    const response = await fetch(`${AGENT_BASE}/api/test-connection`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connection_type: draft.connection_type, printer_name: draft.name, local_identifier: localIdentifier, ip_address: draft.ip_address, port: Number(draft.port), baud_rate: Number(draft.baud_rate) }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.connected !== true) throw new Error(result.message || 'The read-only printer connection check failed. No print job was sent.');
  }

  async function saveDevice() {
    setBusy(true); setMessage(''); setError(''); setDiagnosticRequestId('');
    try {
      if (!canManage) throw new Error('Printer management permission is required to configure production devices.');
      if (!plantId || !lineId) throw new Error('Select a plant and production line before saving hardware configuration.');
      if (!deviceDraft.name.trim() || !deviceDraft.manufacturer.trim() || !deviceDraft.model.trim()) throw new Error('Enter a device name, manufacturer, and model.');
      const printerType = deviceDraft.printer_type;
      const protocolRequired = deviceDraft.category === 'printer' && ['cij', 'tij'].includes(printerType);
      const formats = deviceDraft.supported_formats.split(',').map((format) => format.trim().toLowerCase()).filter(Boolean);
      const connectionIdentifier = deviceDraft.connection_type === 'rs232' ? deviceDraft.com_port : deviceDraft.usb_identifier;
      if (deviceDraft.category === 'printer' && !protocolRequired) await safePrinterTest(deviceDraft);
      const deviceId = deviceDraft.device_id || `rxtrace-device:${crypto.randomUUID()}`;
      if (deviceDraft.category === 'printer' && !editingDeviceId) {
        const profileBody = {
          id: editingProfileId || undefined, edit: Boolean(editingProfileId), device_id: deviceId,
          printer_name: deviceDraft.name, brand: deviceDraft.manufacturer, model: deviceDraft.model, printer_type: printerType,
          connection_type: deviceDraft.connection_type, local_identifier: connectionIdentifier,
          ip_address: deviceDraft.ip_address || undefined, port: deviceDraft.port ? Number(deviceDraft.port) : undefined,
          baud_rate: deviceDraft.baud_rate ? Number(deviceDraft.baud_rate) : undefined,
          supported_formats: formats, protocol: deviceDraft.protocol || undefined, plant_id: plantId, production_line_id: lineId,
          connection_tested: !protocolRequired, confirmed: true,
        };
        await parseResponse(await fetch('/api/print/printers', { method: editingProfileId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profileBody) }), 'Could not save the printer profile.');
      }
      const connectionDetails = {
        ip_address: deviceDraft.ip_address || null,
        port: deviceDraft.port ? Number(deviceDraft.port) : null,
        local_identifier: connectionIdentifier || null,
        usb_identifier: deviceDraft.connection_type === 'usb' ? connectionIdentifier || null : null,
        com_port: deviceDraft.connection_type === 'rs232' ? connectionIdentifier || null : null,
        baud_rate: deviceDraft.baud_rate ? Number(deviceDraft.baud_rate) : null,
      };
      const parameters = Object.fromEntries(Object.entries(deviceDraft.parameters).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]));
      if (deviceDraft.category !== 'printer' || pairedScopeMatches) {
        if (!pairedScopeMatches) throw new Error('Pair the Local Line Agent with this company, plant, and line before saving device configuration.');
        await parseResponse(await fetch(`${AGENT_BASE}/api/devices`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            device_id: deviceId, name: deviceDraft.name, category: deviceDraft.category, manufacturer: deviceDraft.manufacturer,
            model: deviceDraft.model, connection_type: deviceDraft.connection_type, connection_details: connectionDetails,
            protocol: deviceDraft.protocol, printer_type: printerType, supported_formats: formats, parameters,
            plant_id: plantId, production_line_id: lineId, enabled: true,
          }),
        }), 'Could not save device configuration to the paired Local Line Agent.');
        if (deviceDraft.category === 'printer' && !protocolRequired) {
          const checkResponse = await fetch(`${AGENT_BASE}/api/device-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: deviceId }) });
          await parseResponse(checkResponse, 'Saved the profile, but its agent connection check failed.');
        }
      }
      setMessage(protocolRequired ? 'Printer profile saved. Model protocol required; manual output remains available.' : 'Configuration saved. Discovery and connection checks do not send print or machine-control commands.');
      setDeviceDraft(DEFAULT_DEVICE); setEditingDeviceId(''); setEditingProfileId('');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save device configuration.'); }
    finally { setBusy(false); }
  }

  async function testDevice(device: Device) {
    setBusy(true); setMessage(''); setError(''); setDiagnosticRequestId('');
    try {
      const result = await parseResponse(await fetch(`${AGENT_BASE}/api/device-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: device.device_id }) }), 'Device connection test did not pass.');
      setMessage(result.connected ? 'Read-only connection check passed. No machine command was sent.' : result.friendly_error || result.message || 'Device is not configured for connection testing.');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Device connection test did not pass.'); await refresh(); }
    finally { setBusy(false); }
  }

  async function toggleDevice(device: Device) {
    setBusy(true); setMessage(''); setError('');
    try {
      if (device.device_id.startsWith('windows:')) throw new Error('Windows detected queues cannot be enabled or disabled here. Configure a line printer profile first.');
      if (device.device_id.startsWith('printer:') && !localDevices.some((item) => item.device_id === device.device_id)) throw new Error('Edit or disable this printer profile in Printer profiles below.');
      await parseResponse(await fetch(`${AGENT_BASE}/api/devices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set_enabled', device_id: device.device_id, enabled: device.enabled === false }) }), 'Could not update device state.');
      setMessage(device.enabled === false ? 'Device enabled.' : 'Device disabled.');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update device state.'); }
    finally { setBusy(false); }
  }

  async function togglePrinterProfile(profile: Record<string, any>) {
    setBusy(true); setMessage(''); setError('');
    try {
      await parseResponse(await fetch('/api/print/printers', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: profile.id, is_active: profile.is_active === false }) }), 'Could not update printer profile.');
      setMessage(profile.is_active === false ? 'Printer profile enabled.' : 'Printer profile disabled.');
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update printer profile.'); }
    finally { setBusy(false); }
  }

  const scopedAgents = cloudAgents.filter((agent) => agent.status === 'active');
  const cloudDevices = scopedAgents.flatMap((agent) => agent.devices || []).map((device: Device) => {
    const details = device.details || {};
    const connected = Boolean((details as any).connected);
    return { ...device, configured: Boolean((details as any).configured), detected: Boolean((details as any).detected), connected, enabled: (details as any).enabled !== false, protocol: device.protocol || (details as any).protocol || null, parameters: (details as any).parameters || {}, connection_details: (details as any).connection_details || {}, last_seen_at: (details as any).last_seen_at || (connected ? device.last_seen_at : null) };
  });
  const devices = localDevices.length ? localDevices : cloudDevices;
  const agentState = localStatus ? (localStatus.paired ? 'Connected' : 'Running but not paired') : 'Not connected';

  return <div className="mx-auto max-w-6xl space-y-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-3xl font-semibold text-slate-900">Hardware Integration</h1><p className="mt-1 text-sm text-slate-600">Connect a local line computer, review detected hardware, and configure devices for this production line.</p></div>
      <button type="button" onClick={() => void refresh()} disabled={busy || contextLoading} className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50"><RefreshCw className="h-4 w-4" /> Refresh</button>
    </header>

    <section className="rounded-xl border border-teal-200 bg-teal-50 p-4">
      <div className="flex items-center gap-2 font-semibold text-teal-950"><ShieldCheck className="h-5 w-5" /> Current work area</div>
      <p className="mt-2 text-sm text-teal-900">{data?.company?.name || 'Company'} · {selectedPlant?.name || 'Select a plant'} · {selectedLine?.name || 'Select a production line'}</p>
      {!plantId || !lineId ? <p className="mt-2 text-sm text-amber-800">Choose a plant and production line in the work area bar before pairing or saving device configuration.</p> : null}
    </section>

    {error ? <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div> : null}
    {message ? <div role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{message}</div> : null}

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h2 className="flex items-center gap-2 text-lg font-semibold"><Download className="h-5 w-5 text-teal-700" /> Download Windows Agent</h2><p className="mt-1 max-w-3xl text-sm text-slate-600">Install the Local Line Agent on the Windows computer connected to your production hardware. Setup includes Node.js 24 and starts the agent automatically for this Windows user.</p></div>
        {windowsRelease ? <a href={windowsRelease.downloadUrl} download={windowsRelease.fileName} className="inline-flex shrink-0 items-center gap-2 rounded-md bg-teal-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-900"><Download className="h-4 w-4" /> Download Installer</a> : <span role="status" className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">Verified Windows release unavailable</span>}
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-lg bg-slate-50 p-4 text-sm"><h3 className="font-semibold text-slate-900">System requirements</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-slate-600"><li>Windows 10 64-bit (version 1803 or later) or Windows 11 64-bit.</li><li>About 150 MB of free disk space and a signed-in Windows account for the line computer.</li><li>Internet access for pairing and signed cloud synchronization. Printer drivers remain managed by Windows.</li>{windowsRelease ? <li>Installer {windowsRelease.installerVersion}; bundled Node.js {windowsRelease.nodeVersion} (64-bit).</li> : null}</ul>{windowsRelease ? <p className="mt-3 break-all text-xs text-slate-500">SHA-256: <code>{windowsRelease.sha256}</code></p> : null}</div>
        <div className="rounded-lg bg-teal-50 p-4 text-sm text-teal-950"><h3 className="font-semibold">Install and connect this line</h3><ol className="mt-2 list-decimal space-y-1 pl-5 text-teal-900"><li>Run the installer on the line computer.</li><li>Enter the exact RxTrace dashboard origin when prompted. The agent binds to loopback and allows this origin only.</li><li>Select this plant and line, then choose Connect Agent.</li><li>Discovery lists Windows printer queues and saved configurations; it sends no print, PLC, or reject commands.</li></ol></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3 text-sm">
        <div><span>Agent status: </span><strong className={localStatus?.paired ? 'text-emerald-800' : localStatus ? 'text-amber-800' : 'text-slate-700'}>{agentState}</strong>{localStatus ? <span className="ml-3 text-slate-600">Cloud sync: <strong>{String(localStatus.cloud_status || 'unknown')}</strong> · {String(localStatus.queued_events ?? 0)} event(s) queued</span> : null}</div>
        <div className="flex flex-wrap gap-2"><button type="button" onClick={() => void connectAgent()} disabled={busy || contextLoading || !plantId || !lineId || (!canManage && Boolean(localStatus && !localStatus.paired))} className="rounded-md bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Connect Agent</button><button type="button" onClick={() => void reconnectAgent()} disabled={busy || !localStatus?.paired} className="rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-900 disabled:opacity-50">Reconnect</button></div>
      </div>
      {localStatus?.paired && !pairedScopeMatches ? <p className="mt-2 text-xs text-amber-800">This workstation is paired to a different company, plant, or line. Its configuration cannot be edited from the selected work area.</p> : null}
      {!canManage ? <p className="mt-2 text-xs text-slate-500">Your role can view hardware status. Pairing and configuration require printer management permission.</p> : null}
      {isAdmin ? <details className="mt-3 rounded border border-slate-200 p-3 text-xs text-slate-600" open={adminTroubleshooting} onToggle={(event) => setAdminTroubleshooting(event.currentTarget.open)}><summary className="cursor-pointer font-semibold text-slate-700">Administrator troubleshooting</summary><p className="mt-2">Local agent ID: {String(localStatus?.agent_id || 'Not paired')}</p><p className="mt-1 break-all">One-time pairing code: {pairingCode || 'No active code'}</p><p className="mt-1 break-all">Request ID: {diagnosticRequestId || 'Not available'}</p><p className="mt-1">Agent data directory: {String(localStatus?.data_directory || 'Not reported')}</p></details> : null}
    </section>

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2"><Wrench className="h-5 w-5 text-teal-700" /><h2 className="text-lg font-semibold">Configure a device</h2></div>
      <p className="mt-1 text-sm text-slate-600">Configurations are stored with the paired company, plant, and line. Setup and connection testing are read-only for production machinery.</p>
      {!canManage ? <p className="mt-3 text-sm text-slate-500">Your role can view device status but cannot change configuration.</p> : <>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium text-slate-700">Category<select value={deviceDraft.category} onChange={(event) => setDeviceDraft({ ...deviceDraft, category: event.target.value, parameters: {} })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">{CATEGORIES.map((category) => <option key={category} value={category}>{category === 'plc' ? 'PLC' : category.toUpperCase() === category ? category : category[0].toUpperCase() + category.slice(1)}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-700">Device name<input value={deviceDraft.name} onChange={(event) => setDeviceDraft({ ...deviceDraft, name: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-700">Manufacturer<input value={deviceDraft.manufacturer} onChange={(event) => setDeviceDraft({ ...deviceDraft, manufacturer: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-700">Model<input value={deviceDraft.model} onChange={(event) => setDeviceDraft({ ...deviceDraft, model: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-700">Connection type<select value={deviceDraft.connection_type} onChange={(event) => setDeviceDraft({ ...deviceDraft, connection_type: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"><option value="windows">Windows printer queue</option><option value="ethernet">Ethernet / TCP-IP</option><option value="usb">USB</option><option value="rs232">Serial / COM</option><option value="unknown">Manual / not attached</option></select></label>
          {deviceDraft.connection_type === 'ethernet' ? <><label className="text-xs font-medium text-slate-700">IP address<input value={deviceDraft.ip_address} onChange={(event) => setDeviceDraft({ ...deviceDraft, ip_address: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label><label className="text-xs font-medium text-slate-700">Port<input value={deviceDraft.port} onChange={(event) => setDeviceDraft({ ...deviceDraft, port: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label></> : null}
          {deviceDraft.connection_type === 'windows' || deviceDraft.connection_type === 'usb' ? <label className="text-xs font-medium text-slate-700">Windows queue / USB details<input value={deviceDraft.usb_identifier} onChange={(event) => setDeviceDraft({ ...deviceDraft, usb_identifier: event.target.value })} placeholder="Queue name or USB identifier" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label> : null}
          {deviceDraft.connection_type === 'rs232' ? <><label className="text-xs font-medium text-slate-700">COM port<input value={deviceDraft.com_port} onChange={(event) => setDeviceDraft({ ...deviceDraft, com_port: event.target.value })} placeholder="COM3" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label><label className="text-xs font-medium text-slate-700">Baud rate<input value={deviceDraft.baud_rate} onChange={(event) => setDeviceDraft({ ...deviceDraft, baud_rate: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label></> : null}
          <label className="text-xs font-medium text-slate-700">Protocol<input value={deviceDraft.protocol} onChange={(event) => setDeviceDraft({ ...deviceDraft, protocol: event.target.value })} placeholder="Model protocol, if known" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>
          {deviceDraft.category === 'printer' ? <><label className="text-xs font-medium text-slate-700">Printer type<select value={deviceDraft.printer_type} onChange={(event) => setDeviceDraft({ ...deviceDraft, printer_type: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"><option value="label">Label printer</option><option value="windows">Windows printer</option><option value="network">Network printer</option><option value="industrial">Industrial printer</option><option value="cij">CIJ printer</option><option value="tij">TIJ printer</option><option value="print_and_apply">Print-and-apply</option></select></label><label className="text-xs font-medium text-slate-700">Supported output formats<input value={deviceDraft.supported_formats} onChange={(event) => setDeviceDraft({ ...deviceDraft, supported_formats: event.target.value })} placeholder="PDF, ZPL" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label></> : null}
          {(CATEGORY_PARAMETERS[deviceDraft.category] || []).map((field) => <label key={field.key} className="text-xs font-medium text-slate-700">{field.label}<input value={deviceDraft.parameters[field.key] || ''} onChange={(event) => setDeviceDraft({ ...deviceDraft, parameters: { ...deviceDraft.parameters, [field.key]: event.target.value } })} placeholder={field.placeholder} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" /></label>)}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-600">{PARAMETER_HELP[deviceDraft.category]}</p><div className="flex gap-2"><button type="button" onClick={() => { setDeviceDraft(DEFAULT_DEVICE); setEditingDeviceId(''); setEditingProfileId(''); }} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium">Cancel edit</button><button type="button" onClick={() => void saveDevice()} disabled={busy || !plantId || !lineId || !localStatus?.paired} className="rounded-md bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{editingDeviceId || editingProfileId ? 'Save changes' : 'Save configuration'}</button></div></div>
      </>}
    </section>

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-lg font-semibold"><Cpu className="h-5 w-5 text-teal-700" /> Device inventory</h2><p className="mt-1 text-sm text-slate-600">Detected means the agent listed a Windows queue. Configured means a line profile exists. Connected is shown only after a read-only check passes.</p></div><button type="button" onClick={() => void refresh()} disabled={busy || !localStatus} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">Refresh discovery</button></div>
      {devices.length ? <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{devices.map((device) => <article key={`${device.device_id}:${device.category}`} className="rounded-lg border border-slate-200 p-3">
        <div className="flex items-start justify-between gap-2"><div><p className="font-semibold capitalize text-slate-900">{device.category.replace(/_/g, ' ')}{device.simulated ? ' · Simulator' : ''}</p><p className="mt-0.5 text-sm text-slate-700">{device.name || device.manufacturer} · {device.model}</p></div><span className={`rounded-full px-2 py-1 text-xs ${device.connected ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-100 text-slate-700'}`}>{deviceState(device)}</span></div>
        <div className="mt-2 flex flex-wrap gap-1 text-[11px]">{device.detected ? <span className="rounded bg-blue-50 px-2 py-1 text-blue-800">Detected</span> : null}{device.configured ? <span className="rounded bg-teal-50 px-2 py-1 text-teal-900">Configured</span> : null}{device.connected ? <span className="rounded bg-emerald-50 px-2 py-1 text-emerald-900">Connected</span> : null}</div>
        <p className="mt-2 text-xs text-slate-500">{device.manufacturer} · {device.connection_type} · Last seen {displayTime(device.last_seen_at)}</p>
        {device.protocol ? <p className="mt-1 text-xs text-slate-500">Protocol: {device.protocol}</p> : null}
        {device.friendly_error ? <p className="mt-2 text-xs text-amber-800">{device.friendly_error}</p> : null}
        {device.supported_formats?.length ? <p className="mt-2 text-xs text-slate-500">Formats: {device.supported_formats.join(', ').toUpperCase()}</p> : null}
        {device.last_test_at ? <p className="mt-1 text-xs text-slate-500">Last test: {displayTime(device.last_test_at)}</p> : null}
        {canManage && pairedScopeMatches && device.detected && !device.configured ? <button type="button" onClick={() => beginDetectedDeviceConfigure(device)} disabled={busy} className="mt-3 rounded border border-teal-700 px-2 py-1 text-xs font-semibold text-teal-900">Configure this queue</button> : null}
        {canManage && pairedScopeMatches && device.configured && !device.device_id.startsWith('windows:') ? <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => beginDeviceEdit(device)} disabled={busy} className="rounded border border-slate-300 px-2 py-1 text-xs font-medium">Edit</button><button type="button" onClick={() => void testDevice(device)} disabled={busy || device.enabled === false} className="rounded border border-teal-700 px-2 py-1 text-xs font-medium text-teal-900">Safe connection test</button><button type="button" onClick={() => void toggleDevice(device)} disabled={busy} className="rounded border border-slate-300 px-2 py-1 text-xs font-medium">{device.enabled === false ? 'Enable' : 'Disable'}</button></div> : null}
      </article>)}</div> : <div className="mt-3 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">{localStatus ? 'No device queues or configurations are available yet. Add a device above or connect its Windows printer queue.' : 'Connect the Local Line Agent on the production computer to discover Windows printer queues.'}</div>}
      {devices.length ? <p className="mt-3 text-xs text-slate-500">Discovery reads Windows queue inventory and saved agent configuration. PLCs, sensors, encoders, rejectors, HMIs, scanners, and gateways require a model protocol adapter before device-level connection is reported.</p> : null}
    </section>

    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Printer profiles</h2><p className="mt-1 text-sm text-slate-600">Existing profiles remain line-scoped. Last test status is historical; the Connected badge above requires a successful current agent check.</p>
      {printerProfiles.length ? <div className="mt-4 space-y-2">{printerProfiles.map((profile) => <div key={String(profile.id)} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 text-sm"><div><strong>{String(profile.printer_name)}</strong><span className="text-slate-600"> · {String(profile.brand || 'Unknown manufacturer')} · {String(profile.model || profile.connection_type)}</span><p className="mt-1 text-xs text-slate-500">{profile.is_active === false ? 'Disabled' : `Last test: ${String(profile.last_connection_status || 'not tested')}`} · {String(profile.connection_type)} · {String(profile.protocol || 'Protocol not set')}</p>{['cij', 'tij'].includes(String(profile.printer_type)) ? <p className="mt-1 text-xs text-amber-800">Model protocol required</p> : null}</div>{canManage ? <div className="flex gap-2"><button type="button" onClick={() => beginPrinterEdit(profile)} disabled={busy} className="rounded border border-slate-300 px-2 py-1 text-xs font-medium">Edit</button><button type="button" onClick={() => void togglePrinterProfile(profile)} disabled={busy} className="rounded border border-slate-300 px-2 py-1 text-xs font-medium">{profile.is_active === false ? 'Enable' : 'Disable'}</button></div> : null}</div>)}</div> : <p className="mt-3 text-sm text-slate-600">No printer profiles are configured for this line.</p>}
    </section>

    <section className="grid gap-4 md:grid-cols-2"><article className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">Paired line agents</h3>{scopedAgents.length ? <div className="mt-2 space-y-2">{scopedAgents.map((agent) => <div key={agent.id} className="rounded border border-slate-200 p-3"><p className="font-medium">{agent.name} · {agent.health_status}</p><p className="mt-1 text-xs text-slate-500">Last agent contact: {displayTime(agent.last_seen_at)} · {agent.devices.length} reported device(s)</p></div>)}</div> : <p className="mt-2 text-sm text-slate-600">No paired cloud agent is reported for this selected line.</p>}</article><article className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">Current adapter capabilities</h3><p className="mt-2 text-sm text-slate-600">Windows printer queue detection and read-only TCP/queue checks are available. Device-level support for scanner, PLC, sensor, encoder, rejector, HMI, and gateway models requires a matching adapter and protocol.</p><p className="mt-2 text-sm text-slate-600">No discovery or setup action sends print output or machine-control commands.</p></article></section>
    {busy ? <p className="flex items-center gap-2 text-xs text-slate-500"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />Working with the local agent or cloud service…</p> : null}
  </div>;
}
