export type IntegrationCategory = 'erp' | 'wms' | 'mes' | 'pos' | '3pl' | 'regulatory';
export type IntegrationEnvironment = 'sandbox' | 'production';
export type ConnectionStatus =
  | 'configuration_required' | 'configured' | 'connected' | 'authentication_failed'
  | 'endpoint_unavailable' | 'permission_denied' | 'rate_limited' | 'error';

export type ProviderDefinition = {
  providerKey: string;
  category: IntegrationCategory;
  displayName: string;
  authStrategies: string[];
  capabilities: string[];
  adapterVersion: string;
  connectionMode: 'configuration_only' | 'file_exchange' | 'verified_api';
  notes: string;
};

export type ConnectorConfiguration = {
  providerKey: string;
  environment: IntegrationEnvironment;
  endpointUrl?: string | null;
  authStrategy?: string | null;
  credentialConfigured?: boolean;
  enabled?: boolean;
};

export type AdapterOperation = {
  status: 'configuration_required' | 'not_connected' | 'unsupported';
  providerKey: string;
  requestId: string;
  message: string;
  records: [];
};

export type ConnectionTestResult = {
  providerKey: string;
  status: ConnectionStatus;
  checkedAt: string;
  message: string;
  liveRequestMade: false;
};

export interface ConnectorAdapter {
  readonly providerKey: string;
  getCapabilities(): string[];
  testConnection(configuration: ConnectorConfiguration): Promise<ConnectionTestResult>;
  pullProducts(requestId: string): Promise<AdapterOperation>;
  pullSKUs(requestId: string): Promise<AdapterOperation>;
  pullBatches(requestId: string): Promise<AdapterOperation>;
  pullProductionOrders(requestId: string): Promise<AdapterOperation>;
  pullInventory(requestId: string): Promise<AdapterOperation>;
  pushSerials(requestId: string): Promise<AdapterOperation>;
  pushAggregation(requestId: string): Promise<AdapterOperation>;
  pushShipments(requestId: string): Promise<AdapterOperation>;
  pushReceipts(requestId: string): Promise<AdapterOperation>;
  pushEPCISEvents(requestId: string): Promise<AdapterOperation>;
  receiveWebhook(requestId: string): Promise<AdapterOperation>;
  reconcile(requestId: string): Promise<AdapterOperation>;
  retryFailedRecords(requestId: string): Promise<AdapterOperation>;
}

export const PROVIDER_REGISTRY: readonly ProviderDefinition[] = [
  { providerKey: 'sap_s4hana', category: 'erp', displayName: 'SAP S/4HANA', authStrategies: ['oauth2', 'client_credentials', 'certificate'], capabilities: ['products', 'batches', 'production_orders', 'inventory', 'shipments', 'receipts'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'Vendor credentials and an approved API contract are required.' },
  { providerKey: 'sap_business_one', category: 'erp', displayName: 'SAP Business One', authStrategies: ['oauth2', 'api_key'], capabilities: ['products', 'batches', 'production_orders', 'inventory', 'shipments', 'receipts'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'Vendor credentials and an approved API contract are required.' },
  { providerKey: 'zoho_books', category: 'erp', displayName: 'Zoho Books', authStrategies: ['oauth2'], capabilities: ['products', 'orders', 'shipments', 'inventory'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'OAuth application credentials and an approved sandbox are required.' },
  { providerKey: 'zoho_inventory', category: 'erp', displayName: 'Zoho Inventory', authStrategies: ['oauth2'], capabilities: ['products', 'batches', 'orders', 'shipments', 'inventory'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'OAuth application credentials and an approved sandbox are required.' },
  { providerKey: 'oracle_erp', category: 'erp', displayName: 'Oracle ERP', authStrategies: ['oauth2', 'client_credentials'], capabilities: ['products', 'orders', 'inventory', 'shipments'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'Tenant-specific endpoint and approved API credentials are required.' },
  { providerKey: 'microsoft_dynamics_365', category: 'erp', displayName: 'Microsoft Dynamics 365', authStrategies: ['oauth2', 'client_credentials'], capabilities: ['products', 'batches', 'production_orders', 'inventory', 'shipments'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'Tenant-specific OAuth application and API permissions are required.' },
  { providerKey: 'tally', category: 'erp', displayName: 'Tally', authStrategies: ['file_exchange', 'basic'], capabilities: ['products', 'orders', 'inventory'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'Use the controlled CSV/XML fallback until an installation API is confirmed.' },
  { providerKey: 'generic_rest', category: 'erp', displayName: 'Generic REST API', authStrategies: ['oauth2', 'api_key', 'client_credentials'], capabilities: ['products', 'batches', 'production_orders', 'inventory', 'shipments', 'receipts', 'serials', 'aggregation', 'epcis'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'The adapter validates setup only. A reviewed provider contract is needed before network calls.' },
  { providerKey: 'generic_soap', category: 'erp', displayName: 'Generic SOAP API', authStrategies: ['basic', 'client_credentials', 'certificate'], capabilities: ['products', 'orders', 'inventory', 'shipments'], adapterVersion: 'phase51-1.0.0', connectionMode: 'configuration_only', notes: 'A reviewed WSDL and approved credentials are required.' },
  { providerKey: 'csv_file_exchange', category: 'erp', displayName: 'CSV File Exchange', authStrategies: ['file_exchange'], capabilities: ['products', 'batches', 'inventory', 'shipments', 'serials', 'aggregation'], adapterVersion: 'phase51-1.0.0', connectionMode: 'file_exchange', notes: 'Use the existing CSV ingestion workflow or upload a mapped file for validation.' },
  { providerKey: 'trusttags_file_exchange', category: 'regulatory', displayName: 'TrustTags File Exchange', authStrategies: ['file_exchange'], capabilities: ['epcis', 'reconciliation'], adapterVersion: 'ke-file-v1', connectionMode: 'file_exchange', notes: 'Uses the existing Kenya / TrustTags file exchange. Undocumented API calls remain disabled.' },
  { providerKey: 'kenya_ppb_epcis_file_exchange', category: 'regulatory', displayName: 'Kenya PPB / EPCIS File Exchange', authStrategies: ['file_exchange'], capabilities: ['epcis', 'reconciliation'], adapterVersion: 'ke-file-v1', connectionMode: 'file_exchange', notes: 'File export and reconciliation are available through the existing Kenya workflow.' },
] as const;

export function getProviderDefinition(providerKey: string): ProviderDefinition | undefined {
  return PROVIDER_REGISTRY.find((provider) => provider.providerKey === providerKey);
}

export class RegistryConnectorAdapter implements ConnectorAdapter {
  constructor(readonly providerKey: string) {}

  getCapabilities() { return getProviderDefinition(this.providerKey)?.capabilities || []; }

  async testConnection(configuration: ConnectorConfiguration): Promise<ConnectionTestResult> {
    const definition = getProviderDefinition(this.providerKey);
    const checkedAt = new Date().toISOString();
    if (!definition) return { providerKey: this.providerKey, status: 'error', checkedAt, message: 'Provider adapter is unavailable.', liveRequestMade: false };
    if (configuration.providerKey !== this.providerKey) return { providerKey: this.providerKey, status: 'error', checkedAt, message: 'Provider configuration does not match this adapter.', liveRequestMade: false };
    if (definition.connectionMode === 'configuration_only') {
      const endpointOkay = !configuration.endpointUrl || isHttpsUrl(configuration.endpointUrl);
      const authReady = configuration.authStrategy === 'file_exchange' || Boolean(configuration.credentialConfigured);
      const endpointRequired = this.providerKey !== 'tally';
      const hasRequiredEndpoint = !endpointRequired || Boolean(configuration.endpointUrl);
      return endpointOkay && authReady && hasRequiredEndpoint
        ? { providerKey: this.providerKey, status: 'configured', checkedAt, message: 'Settings are complete. Live connection testing is waiting for an approved provider contract and sandbox.', liveRequestMade: false }
        : { providerKey: this.providerKey, status: 'configuration_required', checkedAt, message: 'Add a valid HTTPS endpoint and the required authentication details to finish setup.', liveRequestMade: false };
    }
    return { providerKey: this.providerKey, status: configuration.enabled === false ? 'configuration_required' : 'configured', checkedAt, message: configuration.enabled === false ? 'Enable the file exchange to use it.' : 'File exchange is configured. No vendor network request was made.', liveRequestMade: false };
  }

  private unsupported(requestId: string): AdapterOperation {
    return { status: 'configuration_required', providerKey: this.providerKey, requestId, message: 'This connector has no verified live adapter configured.', records: [] };
  }
  async pullProducts(id: string) { return this.unsupported(id); }
  async pullSKUs(id: string) { return this.unsupported(id); }
  async pullBatches(id: string) { return this.unsupported(id); }
  async pullProductionOrders(id: string) { return this.unsupported(id); }
  async pullInventory(id: string) { return this.unsupported(id); }
  async pushSerials(id: string) { return this.unsupported(id); }
  async pushAggregation(id: string) { return this.unsupported(id); }
  async pushShipments(id: string) { return this.unsupported(id); }
  async pushReceipts(id: string) { return this.unsupported(id); }
  async pushEPCISEvents(id: string) { return this.unsupported(id); }
  async receiveWebhook(id: string) { return this.unsupported(id); }
  async reconcile(id: string) { return this.unsupported(id); }
  async retryFailedRecords(id: string) { return this.unsupported(id); }
}

export function createConnectorAdapter(providerKey: string): ConnectorAdapter {
  switch(providerKey){
    case 'sap_s4hana': return new SapS4HanaAdapter();
    case 'sap_business_one': return new SapBusinessOneAdapter();
    case 'zoho_books': return new ZohoBooksAdapter();
    case 'zoho_inventory': return new ZohoInventoryAdapter();
    case 'oracle_erp': return new OracleErpAdapter();
    case 'microsoft_dynamics_365': return new MicrosoftDynamics365Adapter();
    case 'tally': return new TallyAdapter();
    case 'generic_rest': return new GenericRestAdapter();
    case 'generic_soap': return new GenericSoapAdapter();
    case 'csv_file_exchange': return new CsvFileExchangeAdapter();
    case 'trusttags_file_exchange': return new TrustTagsFileExchangeAdapter();
    case 'kenya_ppb_epcis_file_exchange': return new KenyaPpbFileExchangeAdapter();
    default: return new RegistryConnectorAdapter(providerKey);
  }
}

export class SapS4HanaAdapter extends RegistryConnectorAdapter { constructor(){super('sap_s4hana');} }
export class SapBusinessOneAdapter extends RegistryConnectorAdapter { constructor(){super('sap_business_one');} }
export class ZohoBooksAdapter extends RegistryConnectorAdapter { constructor(){super('zoho_books');} }
export class ZohoInventoryAdapter extends RegistryConnectorAdapter { constructor(){super('zoho_inventory');} }
export class OracleErpAdapter extends RegistryConnectorAdapter { constructor(){super('oracle_erp');} }
export class MicrosoftDynamics365Adapter extends RegistryConnectorAdapter { constructor(){super('microsoft_dynamics_365');} }
export class TallyAdapter extends RegistryConnectorAdapter { constructor(){super('tally');} }
export class GenericRestAdapter extends RegistryConnectorAdapter { constructor(){super('generic_rest');} }
export class GenericSoapAdapter extends RegistryConnectorAdapter { constructor(){super('generic_soap');} }
export class CsvFileExchangeAdapter extends RegistryConnectorAdapter { constructor(){super('csv_file_exchange');} }
export class TrustTagsFileExchangeAdapter extends RegistryConnectorAdapter { constructor(){super('trusttags_file_exchange');} }
export class KenyaPpbFileExchangeAdapter extends RegistryConnectorAdapter { constructor(){super('kenya_ppb_epcis_file_exchange');} }

export function isHttpsUrl(value: string): boolean {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}

export function maskCredential(value: string): string {
  if (!value) return '';
  return value.length < 8 ? '••••' : `${value.slice(0, 3)}••••${value.slice(-3)}`;
}
