import http from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAgentServer, discoverPrinters, parseAllowedOrigins } from './server.mjs';
import { createGenericPrinterAdapters, createHardwareAdapter, createSimulatorInventory, deviceSummary } from './adapters.mjs';

const PORT = Number(process.env.RXTRACE_LINE_AGENT_PORT || process.env.RXTRACE_PRINT_AGENT_PORT || 17832);
const AGENT_VERSION = '1.3.0';
const SUPPORTED_FORMATS = new Set(['pdf', 'png', 'jpg', 'zpl', 'epl', 'txt', 'csv']);
const EVENT_TYPES = new Set(['agent.status','device.discovered','device.status','print.queued','print.sent','print.printed','print.failed','scan.received','scan.verified','reject.triggered','aggregation.event','plc.input','plc.output']);
const DEFAULT_DATA_DIR = process.env.RXTRACE_LINE_AGENT_DATA_DIR || process.env.RXTRACE_PRINT_AGENT_DATA_DIR || join(homedir(), '.rxtrace-line-agent');

function json(res, status, data, origin) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-RxTrace-Agent-Timestamp,X-RxTrace-Agent-Signature',
  });
  res.end(JSON.stringify(data));
}

async function readBody(req, maxBytes = 50_000_000) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try { return text ? JSON.parse(text) : {}; } catch { throw new Error('Invalid JSON.'); }
}

function saveJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), process.platform === 'win32' ? undefined : { mode: 0o600 });
  renameSync(temporary, path);
}

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function appendLog(logPath, entry) {
  const item = { timestamp: new Date().toISOString(), ...entry };
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(item)}\n`, process.platform === 'win32' ? undefined : { mode: 0o600 });
  } catch { /* Logging must not stop line operation. */ }
}

function stableEventId(prefix, ...parts) {
  const digest = createHash('sha256').update(parts.map((part) => String(part || '')).join('|')).digest('hex');
  return `${prefix}:${digest}`;
}

function testTcp(host, port, timeout = 2500) {
  return new Promise((resolve) => {
    if (!host || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) return resolve(false);
    const socket = httpNet.createConnection({ host, port: Number(port) });
    const finish = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

import httpNet from 'node:net';

export async function createLineAgentServer({
  allowedOrigins = parseAllowedOrigins(process.env.RXTRACE_LINE_AGENT_ORIGINS || process.env.RXTRACE_PRINT_AGENT_ORIGINS),
  printerDiscovery = discoverPrinters,
  dataDir = DEFAULT_DATA_DIR,
  enableSimulators = process.env.RXTRACE_AGENT_SIMULATOR === '1',
  fetchImpl = fetch,
} = {}) {
  const files = {
    profile: join(dataDir, 'agent.json'),
    devices: join(dataDir, 'devices.json'),
    events: join(dataDir, 'events.json'),
    eventIds: join(dataDir, 'event-identities.json'),
    jobs: join(dataDir, 'jobs.json'),
    printers: join(dataDir, 'printers.json'),
    log: join(dataDir, 'agent.log'),
  };
  mkdirSync(dataDir, { recursive: true });
  let profile = readJson(files.profile, null);
  if (!profile || !profile.installation_id) {
    profile = { installation_id: randomBytes(18).toString('base64url'), agent_name: 'RxTrace Local Line Agent', paired: false };
    saveJson(files.profile, profile);
  }
  let devices = readJson(files.devices, []);
  let eventQueue = readJson(files.events, []);
  let eventIdentities = readJson(files.eventIds, {});
  if (!Array.isArray(devices)) devices = [];
  if (!Array.isArray(eventQueue)) eventQueue = [];
  if (!eventIdentities || typeof eventIdentities !== 'object' || Array.isArray(eventIdentities)) eventIdentities = {};
  let syncing = false;
  let cloudStatus = profile?.paired ? 'unknown' : 'unpaired';

  const persistQueue = () => saveJson(files.events, eventQueue);
  const persistDevices = () => saveJson(files.devices, devices);
  const addEvent = (eventType, payload = {}, options = {}) => {
    if (!EVENT_TYPES.has(eventType)) throw new Error('Unsupported local event type.');
    const eventId = options.eventId || randomBytes(18).toString('base64url');
    const deviceId = options.deviceId || null;
    const requestId = options.requestId || null;
    const payloadHash = createHash('sha256').update(JSON.stringify({ eventType, payload, deviceId, requestId })).digest('hex');
    const priorIdentity = eventIdentities[eventId];
    if (priorIdentity && priorIdentity.payload_hash !== payloadHash) throw new Error('Event ID was replayed with different local event details.');
    const queuedEvent = eventQueue.find((item) => item.event_id === eventId);
    if (queuedEvent) return queuedEvent;
    const occurredAt = priorIdentity?.occurred_at || options.occurredAt || new Date().toISOString();
    if (!priorIdentity) {
      eventIdentities[eventId] = { payload_hash: payloadHash, occurred_at: occurredAt };
      const keys = Object.keys(eventIdentities);
      if (keys.length > 10_000) for (const expired of keys.slice(0, keys.length - 10_000)) delete eventIdentities[expired];
      saveJson(files.eventIds, eventIdentities);
    }
    const event = {
      event_id: eventId,
      event_type: eventType,
      occurred_at: occurredAt,
      device_id: deviceId,
      request_id: requestId,
      payload,
      attempts: 0,
      next_attempt_at: null,
    };
    eventQueue.push(event);
    persistQueue();
    appendLog(files.log, { kind: 'event_queued', event_id: event.event_id, event_type: eventType, device_id: event.device_id });
    return event;
  };

  const getAdapters = async () => {
    const profiles = readJson(files.printers, {});
    const profileRows = Object.values(profiles || {}).filter((profile) => profile.is_active !== false);
    const configuredPrinters = createGenericPrinterAdapters(profileRows);
    const configured = (devices || []).filter((item) => item.enabled !== false).map((item) => createHardwareAdapter(item));
    const adapters = [...configuredPrinters, ...configured];
    if (enableSimulators) adapters.push(...createSimulatorInventory());
    return adapters;
  };

  const inventory = async (runDiscovery = false) => {
    const printers = await printerDiscovery();
    const printerProfiles = Object.values(readJson(files.printers, {}) || {});
    const windowsDevices = (printers || []).map((printer) => {
      const queueName = String(printer.name || '');
      const savedDevice = devices.find((device) => String(device.connection_type).toLowerCase() === 'windows' && String(device.connection_details?.local_identifier || device.connection_details?.windows_queue_name || device.name || '').toLowerCase() === queueName.toLowerCase());
      const savedProfile = printerProfiles.find((item) => String(item.local_identifier || item.printer_name || item.name || '').toLowerCase() === queueName.toLowerCase());
      const configured = Boolean(savedDevice || savedProfile);
      return deviceSummary({
        device_id: savedDevice?.device_id || `windows:${printer.name}`,
        name: printer.name,
        category: 'printer',
        manufacturer: savedDevice?.manufacturer || savedProfile?.brand || printer.manufacturer || 'Unknown manufacturer',
        model: savedDevice?.model || savedProfile?.model || printer.model || printer.DriverName || 'Windows printer queue',
        connection_type: 'windows', firmware: null,
        supported_formats: savedDevice?.supported_formats || savedProfile?.supported_formats || printer.supported_formats || printer.formats || ['pdf', 'png', 'jpg', 'txt', 'csv'],
        protocol: savedDevice?.protocol || savedProfile?.protocol || null,
        connection_details: { ...(savedDevice?.connection_details || {}), local_identifier: queueName, port_name: printer.connection_identifier || null },
        status: savedDevice?.status || 'unknown', configured, detected: true,
        connected: savedDevice?.connected === true, enabled: savedDevice?.enabled !== false,
        last_seen_at: savedDevice?.last_seen_at || null, last_test_at: savedDevice?.last_test_at || null,
        error_code: savedDevice?.error_code || (configured ? null : 'NOT_CONFIGURED'),
        friendly_error: savedDevice?.friendly_error || (configured ? null : 'Detected by Windows. Configure this queue for the selected production line.'),
      });
    });
    const detectedDeviceIds = new Set(windowsDevices.map((item) => item.device_id));
    const configuredDevices = devices.filter((item) => !detectedDeviceIds.has(item.device_id)).map((item) => {
      const queueName = String(item.connection_details?.local_identifier || item.connection_details?.windows_queue_name || item.name || '');
      const detected = String(item.connection_type).toLowerCase() === 'windows' && windowsDevices.some((device) => String(device.connection_details?.local_identifier || '').toLowerCase() === queueName.toLowerCase());
      return deviceSummary(item, {
        configured: true, detected, enabled: item.enabled !== false,
        status: item.enabled === false ? 'unknown' : (item.status || (item.requires_model_protocol ? 'model_protocol_required' : 'unknown')),
        connected: item.enabled !== false && item.connected === true,
        error_code: item.enabled === false ? 'DEVICE_DISABLED' : item.error_code,
        friendly_error: item.enabled === false ? 'This device is disabled.' : item.friendly_error || (item.requires_model_protocol ? 'Model protocol required' : 'Not configured. No model-specific adapter is installed for this device.'),
      });
    });
    const adapters = await getAdapters();
    const simulatedDevices = adapters.filter((adapter) => adapter.config.adapter_type === 'simulator').map((adapter) => ({ ...adapter.getStatus(), simulated: true, detected: false, configured: true, connected: false }));
    const all = [...windowsDevices, ...configuredDevices, ...simulatedDevices];
    if (runDiscovery) {
      if (profile?.paired) {
        for (const device of all.filter((item) => item.detected)) addEvent('device.discovered', device, { deviceId: device.device_id });
        void synchronize();
      }
    }
    return all;
  };

  async function synchronize() {
    if (!profile?.paired || !profile?.cloud_url || !profile?.token) return { synced: 0, status: 'unpaired' };
    if (syncing) return { synced: 0, status: cloudStatus };
    if (!eventQueue.length) return { synced: 0, status: cloudStatus === 'unknown' ? 'online' : cloudStatus };
    syncing = true;
    const pending = eventQueue.filter((event) => !event.next_attempt_at || Date.parse(event.next_attempt_at) <= Date.now()).slice(0, 100);
    if (!pending.length) { syncing = false; return { synced: 0, status: 'retry_wait' }; }
    const body = JSON.stringify({ events: pending.map(({ attempts: _attempts, next_attempt_at: _nextAttempt, ...event }) => event) });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', profile.token).update(`${timestamp}.${body}`).digest('hex');
    try {
      const response = await fetchImpl(`${profile.cloud_url}/api/line-agents/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${profile.token}`,
          'X-RxTrace-Agent-Timestamp': timestamp,
          'X-RxTrace-Agent-Signature': signature,
        },
        body,
        signal: AbortSignal.timeout(12_000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Cloud synchronization returned HTTP ${response.status}`);
      const accepted = new Set(Array.isArray(result.accepted_event_ids) ? result.accepted_event_ids : pending.map((event) => event.event_id));
      eventQueue = eventQueue.filter((event) => !accepted.has(event.event_id));
      persistQueue();
      cloudStatus = 'online';
      appendLog(files.log, { kind: 'events_synced', accepted_count: accepted.size });
      return { synced: accepted.size, status: 'online' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Cloud synchronization failed.';
      const failedIds = new Set(pending.map((event) => event.event_id));
      eventQueue = eventQueue.map((event) => {
        if (!failedIds.has(event.event_id)) return event;
        const attempts = Math.min(Number(event.attempts || 0) + 1, 20);
        const delaySeconds = Math.min(300, 2 ** Math.min(attempts, 8));
        return { ...event, attempts, next_attempt_at: new Date(Date.now() + delaySeconds * 1000).toISOString() };
      });
      persistQueue();
      cloudStatus = 'offline';
      appendLog(files.log, { kind: 'sync_retry_scheduled', message, queue_length: eventQueue.length });
      return { synced: 0, status: 'offline', error: message };
    } finally {
      syncing = false;
    }
  }

  const legacy = createAgentServer({ allowedOrigins, printerDiscovery, dataDir });
  await new Promise((resolve, reject) => {
    legacy.once('error', reject);
    legacy.listen(0, '127.0.0.1', resolve);
  });
  const legacyAddress = legacy.address();
  if (!legacyAddress || typeof legacyAddress === 'string') throw new Error('Could not start printer compatibility service.');
  const legacyBase = `http://127.0.0.1:${legacyAddress.port}`;

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    if (origin && !allowedOrigins.has(origin)) return json(res, 403, { error: 'Origin is not allowed by the RxTrace Local Line Agent.' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-RxTrace-Agent-Timestamp,X-RxTrace-Agent-Signature' } : {});
      return res.end();
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && (path === '/health' || path === '/api/health')) {
        return json(res, 200, { status: 'online', running: true, version: AGENT_VERSION, agent: 'rxtrace-local-line-agent' }, origin);
      }
      if (req.method === 'GET' && path === '/api/status') {
        return json(res, 200, {
          status: 'online', running: true, version: AGENT_VERSION, paired: Boolean(profile?.paired),
          agent_id: profile?.agent_id || null, agent_name: profile?.agent_name || 'RxTrace Local Line Agent',
          company_id: profile?.company_id || null, plant_id: profile?.plant_id || null, production_line_id: profile?.production_line_id || null,
          queued_events: eventQueue.length, cloud_status: cloudStatus, data_directory: dataDir,
        }, origin);
      }
      if (req.method === 'POST' && path === '/api/sync') {
        const result = await synchronize();
        return json(res, eventQueue.length ? 503 : 200, { ...result, queued_events: eventQueue.length }, origin);
      }
      if (req.method === 'POST' && path === '/api/unpair') {
        if (eventQueue.length) return json(res, 409, { error: 'Sync or export pending local events before unpairing.', queued_events: eventQueue.length }, origin);
        profile = { installation_id: randomBytes(18).toString('base64url'), agent_name: 'RxTrace Local Line Agent', paired: false };
        cloudStatus = 'unpaired';
        saveJson(files.profile, profile);
        appendLog(files.log, { kind: 'agent_unpaired' });
        return json(res, 200, { ok: true, paired: false }, origin);
      }
      if (req.method === 'POST' && path === '/api/pair') {
        const input = await readBody(req, 16_000);
        const pairingCode = String(input.pairing_code || '').trim();
        let cloudUrl;
        try { cloudUrl = new URL(String(input.cloud_url || '')).origin; } catch { return json(res, 400, { error: 'Enter the RxTrace cloud URL used to create this pairing code.' }, origin); }
        if (!origin || cloudUrl !== origin || !allowedOrigins.has(cloudUrl)) return json(res, 403, { error: 'Pair this agent from an approved RxTrace dashboard origin.' }, origin);
        if (!/^https:\/\//i.test(cloudUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cloudUrl)) return json(res, 400, { error: 'Pairing requires HTTPS outside local development.' }, origin);
        if (pairingCode.length < 32 || pairingCode.length > 100) return json(res, 400, { error: 'Pairing code is invalid.' }, origin);
        const token = randomBytes(32).toString('base64url');
        const response = await fetchImpl(`${cloudUrl}/api/line-agents/pair`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pairing_code: pairingCode, token_hash: createHash('sha256').update(token).digest('hex'), installation_id: profile.installation_id, agent_name: String(input.agent_name || profile.agent_name).slice(0, 120) }),
          signal: AbortSignal.timeout(12_000),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.item) return json(res, response.status || 502, { error: result.error || 'RxTrace cloud pairing failed. Check the code and internet connection.' }, origin);
        profile = { ...profile, ...result.item, cloud_url: cloudUrl, token, paired: true, paired_at: new Date().toISOString(), agent_name: result.item.name || input.agent_name || profile.agent_name };
        cloudStatus = 'online';
        saveJson(files.profile, profile);
        appendLog(files.log, { kind: 'agent_paired', agent_id: profile.agent_id, plant_id: profile.plant_id, production_line_id: profile.production_line_id });
        return json(res, 201, { paired: true, item: { agent_id: profile.agent_id, name: profile.agent_name, plant_id: profile.plant_id, production_line_id: profile.production_line_id } }, origin);
      }
      if (req.method === 'GET' && path === '/api/devices') return json(res, 200, { items: await inventory(false) }, origin);
      if (req.method === 'POST' && path === '/api/devices/discover') return json(res, 200, { items: await inventory(true), safe_read_only: true, message: 'Discovery lists Windows printer queues and saved profiles. It sends no print, PLC, or reject commands.' }, origin);
      if (req.method === 'POST' && path === '/api/devices') {
        const input = await readBody(req, 24_000);
        if (input.action === 'set_enabled') {
          const index = devices.findIndex((item) => item.device_id === String(input.device_id || ''));
          if (index < 0) return json(res, 404, { error: 'Configured device was not found.' }, origin);
          if (typeof input.enabled !== 'boolean') return json(res, 400, { error: 'Choose whether this device should be enabled.' }, origin);
          devices[index] = { ...devices[index], enabled: input.enabled, connected: false, status: input.enabled ? (devices[index].requires_model_protocol ? 'model_protocol_required' : 'unknown') : 'unknown', error_code: input.enabled ? (devices[index].requires_model_protocol ? 'MODEL_PROTOCOL_REQUIRED' : 'ADAPTER_NOT_CONFIGURED') : 'DEVICE_DISABLED', friendly_error: input.enabled ? (devices[index].requires_model_protocol ? 'Model protocol required' : 'Not configured. Run a safe connection test or install a model-specific adapter.') : 'This device is disabled.', last_seen_at: null, last_test_at: null };
          persistDevices();
          addEvent('device.status', devices[index], { deviceId: devices[index].device_id });
          void synchronize();
          return json(res, 200, { item: deviceSummary(devices[index]) }, origin);
        }
        const category = String(input.category || '').toLowerCase();
        if (!['printer','scanner','plc','sensor','encoder','rejector','hmi','gateway'].includes(category)) return json(res, 400, { error: 'Choose a supported device category.' }, origin);
        if (!profile?.paired) return json(res, 409, { error: 'Pair this Local Line Agent before saving line hardware.' }, origin);
        if ((input.plant_id && String(input.plant_id) !== String(profile.plant_id)) || (input.production_line_id && String(input.production_line_id) !== String(profile.production_line_id))) return json(res, 409, { error: 'This agent is paired to another plant or line. Reconnect it from the paired work area before editing hardware.' }, origin);
        const deviceId = String(input.device_id || `configured:${randomBytes(12).toString('hex')}`).slice(0, 160);
        if (!deviceId) return json(res, 400, { error: 'Device ID is required.' }, origin);
        const prior = devices.find((item) => item.device_id === deviceId);
        const protocolRequired = category === 'printer' && ['cij','tij'].includes(String(input.printer_type || input.adapter_type || '').toLowerCase());
        const connectionDetails = input.connection_details && typeof input.connection_details === 'object' && !Array.isArray(input.connection_details) ? input.connection_details : {};
        const parameters = input.parameters && typeof input.parameters === 'object' && !Array.isArray(input.parameters) ? input.parameters : {};
        if (JSON.stringify(connectionDetails).length > 8_000 || JSON.stringify(parameters).length > 8_000) return json(res, 400, { error: 'Device connection details or parameters exceed the 8 KB limit.' }, origin);
        const device = {
          device_id: deviceId, category, manufacturer: String(input.manufacturer || input.brand || 'Unknown manufacturer').slice(0, 120),
          name: String(input.name || input.device_name || input.printer_name || `${input.model || category} device`).slice(0, 120),
          model: String(input.model || 'Generic device').slice(0, 160), connection_type: String(input.connection_type || 'unknown').slice(0, 80),
          firmware: input.firmware ? String(input.firmware).slice(0, 120) : null,
          supported_formats: Array.isArray(input.supported_formats) ? input.supported_formats.filter((format) => SUPPORTED_FORMATS.has(String(format).toLowerCase())).map((format) => String(format).toLowerCase()) : [],
          protocol: input.protocol ? String(input.protocol).slice(0, 120) : null,
          printer_type: input.printer_type ? String(input.printer_type).slice(0, 80) : null,
          connection_details: connectionDetails, parameters,
          adapter_type: input.adapter_type || input.printer_type || 'generic', requires_model_protocol: protocolRequired,
          company_id: profile.company_id, plant_id: profile.plant_id, production_line_id: profile.production_line_id,
          configured: true, detected: prior?.detected === true, enabled: input.enabled !== false,
          connected: false, last_seen_at: null, last_test_at: null,
          error_code: protocolRequired ? 'MODEL_PROTOCOL_REQUIRED' : 'ADAPTER_NOT_CONFIGURED',
          friendly_error: protocolRequired ? 'Model protocol required' : 'Not configured. Run a safe connection test or install a model-specific adapter.',
          status: protocolRequired ? 'model_protocol_required' : 'unknown',
        };
        devices = [...devices.filter((item) => item.device_id !== deviceId), device];
        persistDevices();
        addEvent('device.status', device, { deviceId });
        void synchronize();
        return json(res, prior ? 200 : 201, { item: deviceSummary(device), message: protocolRequired ? 'Model protocol required. Manual file output remains available.' : 'Saved to this paired company, plant, and production line. No hardware command was sent.' }, origin);
      }
      if (req.method === 'GET' && path === '/api/device-status') {
        const deviceId = url.searchParams.get('device_id') || '';
        const device = (await inventory(false)).find((item) => item.device_id === deviceId);
        return device ? json(res, 200, { item: device }, origin) : json(res, 404, { error: 'Device was not found.' }, origin);
      }
      if (req.method === 'POST' && path === '/api/device-test') {
        const input = await readBody(req, 16_000);
        const config = devices.find((item) => item.device_id === String(input.device_id || ''));
        if (!config) return json(res, 404, { error: 'Device was not found.' }, origin);
        if (config.enabled === false) return json(res, 409, { ok: false, connected: false, error_code: 'DEVICE_DISABLED', friendly_error: 'Enable this device before testing its connection.' }, origin);
        let result;
        const connectionType = String(config.connection_type || '').toLowerCase();
        if (config.requires_model_protocol) {
          result = { ok: false, connected: false, error_code: 'MODEL_PROTOCOL_REQUIRED', friendly_error: 'Model protocol required. No printer or machine command was sent.', device: deviceSummary(config, { status: 'model_protocol_required', connected: false }) };
        } else if (config.category === 'printer' && connectionType === 'ethernet') {
          const connected = await testTcp(String(config.connection_details?.ip_address || ''), Number(config.connection_details?.port || 0));
          const message = connected ? 'TCP port is reachable. No printer data or command was sent.' : 'The configured TCP port did not respond to a read-only connection check.';
          result = { ok: connected, connected, error_code: connected ? null : 'CONNECTION_TEST_FAILED', friendly_error: connected ? null : message, message, device: null };
        } else if (config.category === 'printer' && ['windows', 'usb', 'rs232'].includes(connectionType)) {
          const details = config.connection_details || {};
          const testResponse = await fetchImpl(`${legacyBase}/api/test-connection`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ connection_type: connectionType, printer_name: config.name, local_identifier: details.local_identifier || details.windows_queue_name || details.com_port || '', baud_rate: Number(details.baud_rate || 9600) }),
            signal: AbortSignal.timeout(5_000),
          });
          const tested = await testResponse.json().catch(() => ({}));
          const connected = testResponse.ok && tested.connected === true;
          const message = connected ? 'Read-only queue or COM port check passed. No print job was sent.' : String(tested.message || 'The configured printer queue or COM port is not available.');
          result = { ok: connected, connected, error_code: connected ? null : 'CONNECTION_TEST_FAILED', friendly_error: connected ? null : message, message, device: null };
        } else {
          result = await createHardwareAdapter(config).testConnection();
        }
        const testedAt = new Date().toISOString();
        config.connected = result.connected === true;
        config.status = config.connected ? 'online' : (result.error_code === 'MODEL_PROTOCOL_REQUIRED' ? 'model_protocol_required' : (result.error_code === 'ADAPTER_NOT_CONFIGURED' ? 'unknown' : 'error'));
        config.error_code = result.error_code || null;
        config.friendly_error = result.friendly_error || null;
        config.last_test_at = testedAt;
        config.last_seen_at = config.connected ? testedAt : null;
        persistDevices();
        result.connected = config.connected;
        result.device = deviceSummary(config);
        addEvent('device.status', result.device, { deviceId: input.device_id });
        void synchronize();
        return json(res, result.ok ? 200 : 409, result, origin);
      }
      if (req.method === 'GET' && path === '/api/events') {
        const jobs = readJson(files.jobs, {});
        return json(res, 200, { queued_events: eventQueue.length, events: eventQueue.slice(-200), jobs: Object.values(jobs || {}).slice(-200) }, origin);
      }
      if (req.method === 'GET' && path === '/api/logs') {
        let lines = [];
        try { lines = readFileSync(files.log, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-200).map((line) => JSON.parse(line)); } catch { /* No log entries yet. */ }
        return json(res, 200, { items: lines }, origin);
      }
      if (req.method === 'POST' && path === '/api/scan-events') {
        const input = await readBody(req, 64_000);
        const code = String(input.code || input.scan || '').trim();
        if (!code || code.length > 1024) return json(res, 400, { error: 'Scan input is required and must be 1024 characters or less.' }, origin);
        const event = addEvent(input.validated === true ? 'scan.verified' : 'scan.received', {
          code, source: String(input.source || 'local_scanner').slice(0, 80), validated: input.validated === true,
          result: input.result && typeof input.result === 'object' ? input.result : null,
        }, {
          eventId: input.request_id ? stableEventId(input.validated === true ? 'scan-verified' : 'scan-received', input.request_id) : undefined,
          deviceId: input.device_id ? String(input.device_id).slice(0, 160) : null,
          requestId: input.request_id ? String(input.request_id).slice(0, 160) : null,
        });
        const sync = await synchronize();
        return json(res, 202, { accepted: true, event_id: event.event_id, sync_status: sync.status, queued_events: eventQueue.length }, origin);
      }
      if (req.method === 'POST' && path === '/api/aggregation-events') {
        const input = await readBody(req, 32_000);
        const action = String(input.action || '').trim().toLowerCase();
        if (!['add','remove','deaggregate','aggregate'].includes(action)) return json(res, 400, { error: 'Choose a supported aggregation action.' }, origin);
        const event = addEvent('aggregation.event', {
          action, packaging_level: String(input.packaging_level || '').slice(0, 40),
          parent_code: String(input.parent_code || '').slice(0, 160),
          child_codes: Array.isArray(input.child_codes) ? input.child_codes.slice(0, 1000).map((value) => String(value).slice(0, 160)) : [],
          status: String(input.status || 'received').slice(0, 40),
        }, { eventId: input.request_id ? stableEventId('aggregation', input.request_id) : undefined, deviceId: input.device_id ? String(input.device_id).slice(0, 160) : null, requestId: input.request_id ? String(input.request_id).slice(0, 160) : null });
        void synchronize();
        return json(res, 202, { accepted: true, event_id: event.event_id, queued_events: eventQueue.length }, origin);
      }
      if (req.method === 'POST' && ['/api/jobs', '/api/print', '/print'].includes(path)) {
        const input = await readBody(req);
        const format = String(input.format || '').toLowerCase();
        if (!SUPPORTED_FORMATS.has(format)) return json(res, 400, { error: 'Supported formats are PDF, PNG, ZPL, EPL, TXT and CSV.' }, origin);
        const proxyResponse = await fetchImpl(`${legacyBase}/api/print`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(60_000) });
        const result = await proxyResponse.json().catch(() => ({}));
        if (proxyResponse.ok && result.sent) {
          addEvent('print.sent', { status: result.status || 'queued', printer: input.printer, format, item_count: input.item_count || null }, { eventId: stableEventId('print-sent', input.request_id), deviceId: input.device_id || null, requestId: input.request_id || null });
          void synchronize();
        } else if (input.request_id) {
          addEvent('print.failed', { status: 'failed', printer: input.printer, format, error: result.error || 'Local print job failed.' }, { eventId: stableEventId('print-failed', input.request_id), deviceId: input.device_id || null, requestId: input.request_id });
          void synchronize();
        }
        return json(res, proxyResponse.status, result, origin);
      }
      if (req.method === 'POST' && path === '/api/plc/input') return await plcCommand(req, res, origin, 'readInput');
      if (req.method === 'POST' && path === '/api/plc/output') return await plcCommand(req, res, origin, 'writeOutput');
      if (req.method === 'POST' && path === '/api/reject') {
        const input = await readBody(req, 16_000);
        if (input.confirmed !== true || !input.request_id || !input.device_id) return json(res, 400, { error: 'Confirm the local reject command and provide its device and request IDs.' }, origin);
        const adapter = (await getAdapters()).find((item) => item.config.device_id === input.device_id);
        if (!adapter || adapter.config.category !== 'rejector') return json(res, 404, { error: 'Configured reject mechanism was not found.' }, origin);
        const result = await adapter.writeOutput({ name: input.output || 'reject', value: true });
        const event = result.ok ? 'reject.triggered' : 'device.status';
        addEvent(event, { ...result, request_id: input.request_id, command: 'reject', status: result.ok ? 'success' : 'failed' }, { eventId: stableEventId('reject', input.request_id), deviceId: input.device_id, requestId: input.request_id });
        void synchronize();
        return json(res, result.ok ? 200 : 409, result, origin);
      }

      return await proxyLegacy(req, res, origin);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Local Line Agent request failed.';
      appendLog(files.log, { kind: 'request_error', path, message });
      return json(res, 400, { error: message }, origin);
    }

    async function plcCommand(request, response, requestOrigin, operation) {
      const input = await readBody(request, 16_000);
      if (!input.device_id) return json(response, 400, { error: 'Select a configured PLC or gateway.' }, requestOrigin);
      if (operation === 'writeOutput' && (input.confirmed !== true || !input.request_id)) return json(response, 400, { error: 'Confirm the PLC output and provide a request ID.' }, requestOrigin);
      const adapter = (await getAdapters()).find((item) => item.config.device_id === input.device_id);
      if (!adapter || !['plc','gateway','sensor','encoder'].includes(adapter.config.category)) return json(response, 404, { error: 'Configured PLC or gateway was not found.' }, requestOrigin);
      const result = await adapter[operation](input);
      if (result.ok) {
        addEvent(operation === 'readInput' ? 'plc.input' : 'plc.output', { ...result, status: 'success' }, { eventId: input.request_id ? stableEventId(operation === 'readInput' ? 'plc-input' : 'plc-output', input.device_id, input.request_id) : undefined, deviceId: input.device_id, requestId: input.request_id || null });
        void synchronize();
      }
      return json(response, result.ok ? 200 : 409, result, requestOrigin);
    }

    async function proxyLegacy(request, response, requestOrigin) {
      const headers = { 'Content-Type': request.headers['content-type'] || 'application/json' };
      if (requestOrigin) headers.Origin = requestOrigin;
      const body = ['GET','HEAD'].includes(request.method || 'GET') ? undefined : await new Promise((resolve, reject) => {
        const chunks = []; let size = 0;
        request.on('data', (chunk) => { size += chunk.length; if (size > 50_000_000) reject(new Error('Request is too large.')); else chunks.push(chunk); });
        request.on('end', () => resolve(Buffer.concat(chunks)));
        request.on('error', reject);
      });
      const result = await fetchImpl(`${legacyBase}${request.url || '/'}`, { method: request.method, headers, body, signal: AbortSignal.timeout(60_000) });
      const text = await result.text();
      response.writeHead(result.status, { 'Content-Type': result.headers.get('content-type') || 'application/json; charset=utf-8', ...(requestOrigin ? { 'Access-Control-Allow-Origin': requestOrigin, Vary: 'Origin' } : {}) });
      response.end(text);
    }
  });

  const syncTimer = setInterval(() => { void synchronize(); }, 5_000);
  syncTimer.unref?.();
  server.on('close', () => {
    clearInterval(syncTimer);
    if (legacy.listening) legacy.close();
    appendLog(files.log, { kind: 'agent_shutdown', queued_events: eventQueue.length });
    persistQueue();
  });
  server.locals = { synchronize, getQueueLength: () => eventQueue.length };
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await createLineAgentServer();
  server.listen(PORT, '127.0.0.1', () => console.log(`RxTrace Local Line Agent listening on http://127.0.0.1:${PORT}`));
  const shutdown = () => {
    if (!server.listening) return;
    server.close(() => process.exitCode = 0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
