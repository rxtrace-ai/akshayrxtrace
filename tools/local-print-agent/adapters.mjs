const DEVICE_CATEGORIES = new Set(['printer', 'scanner', 'plc', 'sensor', 'encoder', 'rejector', 'hmi', 'gateway']);
const FORMAT_DEFAULTS = {
  windows_printer: ['pdf', 'png', 'jpg', 'txt', 'csv'],
  network_printer: ['zpl', 'epl', 'txt', 'csv'],
  label_printer: ['zpl', 'epl', 'pdf', 'png'],
  cij_printer: ['txt', 'csv'],
  tij_printer: ['txt', 'csv'],
  print_and_apply: ['zpl', 'epl', 'txt', 'csv'],
};

export function deviceSummary(config, overrides = {}) {
  const status = overrides.status || config.status || 'unknown';
  return {
    device_id: String(config.device_id || config.id || config.name || 'unconfigured-device'),
    manufacturer: config.manufacturer || config.brand || 'Unknown manufacturer',
    model: config.model || 'Generic device',
    category: config.category || 'gateway',
    simulated: config.adapter_type === 'simulator',
    connection_type: config.connection_type || 'unknown',
    firmware: config.firmware || null,
    supported_formats: Array.isArray(config.supported_formats) ? config.supported_formats : [],
    status,
    configured: overrides.configured ?? config.configured ?? true,
    detected: overrides.detected ?? config.detected ?? false,
    connected: overrides.connected ?? config.connected ?? false,
    enabled: overrides.enabled ?? config.enabled ?? true,
    protocol: config.protocol || null,
    connection_details: config.connection_details && typeof config.connection_details === 'object' ? config.connection_details : {},
    parameters: config.parameters && typeof config.parameters === 'object' ? config.parameters : {},
    company_id: config.company_id || null,
    plant_id: config.plant_id || null,
    production_line_id: config.production_line_id || null,
    last_seen_at: overrides.last_seen_at || config.last_seen_at || null,
    last_test_at: overrides.last_test_at || config.last_test_at || null,
    error_code: overrides.error_code ?? config.error_code ?? null,
    friendly_error: overrides.friendly_error ?? config.friendly_error ?? null,
  };
}

export class HardwareAdapter {
  constructor(config = {}) {
    const category = String(config.category || 'gateway').toLowerCase();
    if (!DEVICE_CATEGORIES.has(category)) throw new Error('Unsupported device category');
    this.config = { ...config, category, device_id: String(config.device_id || config.id || config.name || crypto.randomUUID()) };
    this.lastSeenAt = null;
    this.status = config.status || (config.requires_model_protocol ? 'model_protocol_required' : 'unknown');
    this.errorCode = config.error_code || (config.requires_model_protocol ? 'MODEL_PROTOCOL_REQUIRED' : 'ADAPTER_NOT_CONFIGURED');
    this.friendlyError = config.friendly_error || (config.requires_model_protocol ? 'Model protocol required' : 'Not configured. No model-specific adapter is installed for this device.');
  }

  getCapabilities() {
    return {
      category: this.config.category,
      operations: this.config.adapter_type === 'simulator' ? ['discover', 'connect', 'disconnect', 'getStatus', 'testConnection', 'print', 'scan', 'readInput', 'writeOutput', 'start', 'stop', 'reset'] : ['discover', 'getStatus', 'testConnection'],
      formats: this.config.supported_formats || FORMAT_DEFAULTS[this.config.adapter_type] || [],
      adapter_type: this.config.adapter_type || 'generic',
      protocol_required: Boolean(this.config.requires_model_protocol),
    };
  }

  getDiagnostics() {
    return { ...this.getCapabilities(), error_code: this.errorCode, friendly_error: this.friendlyError, last_seen_at: this.lastSeenAt };
  }

  async discover() { return [deviceSummary(this.config, this.getStatus())]; }

  async connect() {
    if (this.config.requires_model_protocol) return this.#error('MODEL_PROTOCOL_REQUIRED', 'Model protocol required');
    return this.#error('ADAPTER_NOT_CONFIGURED', 'This device has no model-specific connection adapter configured.');
  }

  async disconnect() { this.config.connected = false; this.status = 'offline'; return { ok: true, device: this.getStatus() }; }
  getStatus() { return deviceSummary(this.config, { status: this.status, connected: this.config.connected === true && this.status === 'online', error_code: this.errorCode, friendly_error: this.friendlyError, last_seen_at: this.lastSeenAt }); }
  async testConnection() { return this.config.requires_model_protocol ? this.#error('MODEL_PROTOCOL_REQUIRED', 'Model protocol required') : this.#error('ADAPTER_NOT_CONFIGURED', 'This device has no model-specific connection adapter configured.'); }
  async print() { return this.#error('ADAPTER_NOT_CONFIGURED', 'Printing requires a configured printer adapter. Download a print file and print manually.'); }
  async scan() { return this.#error('ADAPTER_NOT_CONFIGURED', 'Scanning requires a configured scanner adapter.'); }
  async readInput() { return this.#error('ADAPTER_NOT_CONFIGURED', 'PLC input requires a configured gateway adapter.'); }
  async writeOutput() { return this.#error('ADAPTER_NOT_CONFIGURED', 'PLC output requires a configured gateway adapter.'); }
  async start() { return this.#error('ADAPTER_NOT_CONFIGURED', 'This device has no model-specific control adapter configured.'); }
  async stop() { return this.#error('ADAPTER_NOT_CONFIGURED', 'This device has no model-specific control adapter configured.'); }
  async reset() { return this.#error('ADAPTER_NOT_CONFIGURED', 'This device has no model-specific control adapter configured.'); }

  #error(code, message) {
    this.status = code === 'MODEL_PROTOCOL_REQUIRED' ? 'model_protocol_required' : 'error';
    this.errorCode = code;
    this.friendlyError = message;
    return { ok: false, error_code: code, friendly_error: message, device: this.getStatus() };
  }
}

export class SimulatorAdapter extends HardwareAdapter {
  constructor(config = {}) {
    super({ ...config, status: 'ready' });
    this.status = 'ready';
    this.errorCode = null;
    this.friendlyError = null;
    this.outputs = new Map();
  }

  async connect() { this.config.connected = true; this.status = 'online'; this.lastSeenAt = new Date().toISOString(); return { ok: true, device: this.getStatus() }; }
  async disconnect() { this.config.connected = false; this.status = 'offline'; return { ok: true, device: this.getStatus() }; }
  async testConnection() { this.lastSeenAt = new Date().toISOString(); this.status = 'online'; this.config.connected = true; return { ok: true, connected: true, device: this.getStatus() }; }
  async print(job = {}) {
    const format = String(job.format || '').toLowerCase();
    const supported = this.config.supported_formats || [];
    if (!supported.includes(format)) return this.#simulationError('UNSUPPORTED_FORMAT', `Simulator does not support ${format || 'this'} format.`);
    this.lastSeenAt = new Date().toISOString();
    this.status = 'ready';
    return { ok: true, simulated: true, request_id: job.request_id || null, device: this.getStatus() };
  }
  async scan(input = {}) {
    this.lastSeenAt = new Date().toISOString();
    return { ok: true, simulated: true, code: String(input.code || ''), device: this.getStatus() };
  }
  async readInput(input = {}) {
    const name = String(input.name || input.address || 'input-0');
    this.lastSeenAt = new Date().toISOString();
    return { ok: true, simulated: true, name, value: this.outputs.get(name) ?? false, device: this.getStatus() };
  }
  async writeOutput(input = {}) {
    const name = String(input.name || input.address || 'output-0');
    this.outputs.set(name, Boolean(input.value));
    this.lastSeenAt = new Date().toISOString();
    return { ok: true, simulated: true, name, value: Boolean(input.value), device: this.getStatus() };
  }
  async start() { this.status = 'online'; this.lastSeenAt = new Date().toISOString(); return { ok: true, simulated: true, device: this.getStatus() }; }
  async stop() { this.status = 'ready'; return { ok: true, simulated: true, device: this.getStatus() }; }
  async reset() { this.outputs.clear(); this.status = 'ready'; this.lastSeenAt = new Date().toISOString(); return { ok: true, simulated: true, device: this.getStatus() }; }

  #simulationError(code, message) { this.status = 'error'; this.errorCode = code; this.friendlyError = message; return { ok: false, error_code: code, friendly_error: message, device: this.getStatus() }; }
}

export function createHardwareAdapter(config) {
  if (config.adapter_type === 'simulator') return new SimulatorAdapter(config);
  return new HardwareAdapter(config);
}

export function createSimulatorInventory() {
  const devices = [
    ['sim-printer-label', 'printer', 'label_printer', ['zpl', 'epl', 'pdf', 'png']],
    ['sim-scanner-usb', 'scanner', 'usb_keyboard_scanner', []],
    ['sim-plc-gateway', 'plc', 'generic_plc', []],
    ['sim-conveyor-sensor', 'sensor', 'generic_sensor', []],
    ['sim-encoder', 'encoder', 'generic_encoder', []],
    ['sim-rejector', 'rejector', 'generic_rejector', []],
    ['sim-industrial-hmi', 'hmi', 'generic_hmi', []],
  ];
  return devices.map(([device_id, category, adapter_type, supported_formats]) => createHardwareAdapter({
    device_id, category, adapter_type, supported_formats,
    manufacturer: 'RxTrace Simulator', model: `${category} simulator`, connection_type: 'simulator',
    status: 'ready', firmware: null,
  }));
}

export function createGenericPrinterAdapters(profiles = []) {
  return profiles.map((profile) => createHardwareAdapter({
    device_id: profile.device_id || `printer:${profile.name || profile.printer_name}`,
    name: profile.name || profile.printer_name,
    category: 'printer',
    adapter_type: profile.printer_type || profile.type || 'generic_printer',
    connection_type: profile.connection_type || 'unknown',
    manufacturer: profile.manufacturer || profile.brand,
    model: profile.model,
    firmware: profile.firmware,
    supported_formats: profile.supported_formats || profile.formats || [],
    status: profile.status || 'unknown',
    configured: true,
    detected: false,
    connected: false,
    enabled: profile.is_active !== false,
    protocol: profile.protocol || null,
    connection_details: {
      ip_address: profile.ip_address || null,
      port: profile.port || null,
      local_identifier: profile.local_identifier || null,
      baud_rate: profile.baud_rate || null,
    },
    requires_model_protocol: ['cij', 'tij'].includes(String(profile.printer_type || '').toLowerCase()),
  }));
}
