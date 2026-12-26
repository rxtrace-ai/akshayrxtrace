import { buildSsccElementString } from '@/lib/gs1/universal';

export type TrustTagsAggregationPayload = {
  request_id: string;
  company_id: string;
  event_time: string;
  parent: { level: 'box' | 'carton' | 'pallet'; sscc: string };
  children: Array<{ level: 'unit' | 'box' | 'carton'; code: string }>;
};

export type TrustTagsStatus = 'accepted' | 'rejected' | 'warning' | 'pending' | 'not_connected';

export function createTrustTagsAggregationPayload(input: TrustTagsAggregationPayload): TrustTagsAggregationPayload {
  if (!input.request_id.trim() || !input.company_id.trim()) throw new Error('Request and company IDs are required');
  buildSsccElementString(input.parent.sscc);
  if (!input.children.length) throw new Error('At least one child code is required');
  if (input.children.length > 1000) throw new Error('An aggregation payload may contain at most 1000 child codes');
  const unique = new Set<string>();
  for (const child of input.children) {
    const key = `${child.level}:${child.code}`;
    if (!child.code.trim() || unique.has(key)) throw new Error('Child codes must be non-empty and unique');
    unique.add(key);
  }
  return { ...input, children: input.children.map((child) => ({ ...child })) };
}

export function mockTrustTagsResponse(payload: TrustTagsAggregationPayload) {
  return {
    status: 'pending' as const,
    request_id: payload.request_id,
    vendor_submission_id: null,
    warnings: ['Mock payload prepared. No TrustTags API guide, credentials or sandbox is configured.'],
    errors: [],
    live_submission: false,
  };
}
