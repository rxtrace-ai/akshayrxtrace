import { describe, expect, it } from 'vitest';
import { createConnectorAdapter, getProviderDefinition, maskCredential, PROVIDER_REGISTRY } from './providerRegistry';
import { previewMappedRecords, validateFieldMapping } from './fieldMapping';

describe('Phase 5.1 provider registry', () => {
  it('includes separate named provider entries without claiming unverified API access', () => {
    expect(PROVIDER_REGISTRY.map((provider) => provider.providerKey)).toContain('sap_s4hana');
    expect(PROVIDER_REGISTRY.map((provider) => provider.providerKey)).toContain('sap_business_one');
    expect(PROVIDER_REGISTRY.find((provider) => provider.providerKey === 'zoho_books')?.connectionMode).toBe('configuration_only');
    expect(getProviderDefinition('trusttags_file_exchange')?.connectionMode).toBe('file_exchange');
  });

  it('checks local connector configuration without making a network request', async () => {
    const adapter = createConnectorAdapter('generic_rest');
    const result = await adapter.testConnection({ providerKey: 'generic_rest', environment: 'sandbox', endpointUrl: 'https://example.test/api', authStrategy: 'api_key', credentialConfigured: true });
    expect(result.status).toBe('configured');
    expect(result.liveRequestMade).toBe(false);
    expect(result.message).toContain('waiting for an approved provider contract');
  });

  it('requires valid configuration and keeps operations safely disconnected', async () => {
    const adapter = createConnectorAdapter('sap_s4hana');
    expect((await adapter.testConnection({ providerKey: 'sap_s4hana', environment: 'sandbox', endpointUrl: 'http://not-secure.test', authStrategy: 'oauth2' })).status).toBe('configuration_required');
    expect((await adapter.pullProducts('request-1')).status).toBe('configuration_required');
  });

  it('masks secrets before presentation', () => {
    expect(maskCredential('super-secret-token')).toBe('sup••••ken');
    expect(maskCredential('short')).toBe('••••');
  });
});

describe('integration field mapping', () => {
  const mapping = {
    sku_code: { externalField: 'ItemCode', required: true },
    quantity: { externalField: 'PlannedQuantity', type: 'number' as const },
    expiry_date: { externalField: 'ExpiryDate', type: 'date' as const },
  };

  it('validates mapping definitions and reports unsupported RxTrace fields', () => {
    expect(validateFieldMapping(mapping).ok).toBe(true);
    expect(validateFieldMapping({ internal_id: { externalField: 'id' } })).toMatchObject({ ok: false });
  });

  it('previews rows with type conversion and friendly row-level issues', () => {
    const result = previewMappedRecords(mapping, [
      { ItemCode: 'SKU-1', PlannedQuantity: '12', ExpiryDate: '2027-03-01' },
      { ItemCode: '', PlannedQuantity: 'many', ExpiryDate: 'bad-date' },
    ]);
    expect(result.rows[0]).toEqual({ sku_code: 'SKU-1', quantity: 12, expiry_date: '2027-03-01' });
    expect(result.validCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.issues.map((issue) => issue.field)).toEqual(['sku_code','quantity','expiry_date']);
  });

  it('converts explicit source date formats and quantity units',()=>{
    const result=previewMappedRecords({manufacturing_date:{externalField:'MadeOn',type:'date',dateFormat:'DD/MM/YYYY'},quantity:{externalField:'Cases',type:'number',unitMultiplier:24}},[{MadeOn:'05/02/2026',Cases:'3'}]);
    expect(result.rows[0]).toEqual({manufacturing_date:'2026-02-05',quantity:72});
    expect(validateFieldMapping({quantity:{externalField:'Cases',type:'number',unitMultiplier:-1}}).ok).toBe(false);
  });
});
