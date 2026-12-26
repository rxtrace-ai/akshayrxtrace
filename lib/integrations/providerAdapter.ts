export type ProviderEnvironment = 'sandbox' | 'production';

export type SerialReceiveRequest = {
  requestId: string;
  companyId: string;
  productId: string;
  batch: string;
  gtin: string;
  quantity?: number;
  environment: ProviderEnvironment;
};

export type ProviderResult<T> = {
  provider: string;
  environment: ProviderEnvironment;
  requestId: string;
  status: 'accepted' | 'rejected' | 'pending' | 'not_connected';
  receivedAt: string;
  data?: T;
  errors: string[];
};

/** Provider contract stays independent from the HTTP/API shape of any vendor. */
export interface SerialProviderAdapter {
  readonly providerKey: string;
  receiveSerials(request: SerialReceiveRequest): Promise<ProviderResult<{ serials: string[] }>>;
}

/** No TrustTags wire contract is present in the repo, so this intentionally performs no network call. */
export class TrustTagsAdapter implements SerialProviderAdapter {
  readonly providerKey = 'trusttags';

  async receiveSerials(request: SerialReceiveRequest): Promise<ProviderResult<{ serials: string[] }>> {
    return {
      provider: this.providerKey,
      environment: request.environment,
      requestId: request.requestId,
      status: 'not_connected',
      receivedAt: new Date().toISOString(),
      errors: ['Awaiting provider API approval. Import an approved TrustTags CSV to receive serials.'],
    };
  }
}
