import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, hasPermission, phase1ScanContext } from '@/lib/phase1/auth';

const contracts = {
  unit: { parent: 'box_sscc', children: 'unit_serials', count: 'aggregated_units' },
  box: { parent: 'carton_sscc', children: 'box_sscc_list', count: 'aggregated_boxes' },
  carton: { parent: 'pallet_sscc', children: 'carton_sscc_list', count: 'aggregated_cartons' },
} as const;

export function aggregationHandler(level: keyof typeof contracts) {
  return async function POST(req: Request) {
    try {
      const { context, response } = await phase1ScanContext(req);
      if (!context) return response!;
      if (!hasPermission(context, 'aggregation.perform')) {
        return apiJson({ error: 'Your role cannot perform aggregation work.' }, { status: 403 });
      }
      const body = await req.json().catch(() => null);
      const contract = contracts[level];
      const parent = body?.[contract.parent];
      const children = body?.[contract.children];
      const requestId = String(body?.request_id || req.headers.get('idempotency-key') || '').trim();
      const plantId = typeof body?.plant_id === 'string' ? body.plant_id : '';
      const lineId = typeof body?.production_line_id === 'string' ? body.production_line_id : '';
      if (typeof parent !== 'string' || !parent.trim() || !Array.isArray(children) ||
          !requestId || requestId.length > 160 ||
          !plantId || !lineId ||
          children.length === 0 || children.length > 1000 ||
          children.some(code => typeof code !== 'string' || !code.trim()) ||
          new Set(children).size !== children.length) {
        return apiJson({ error: 'Unique, non-empty parent and child codes are required (maximum 1000 children)' }, { status: 400 });
      }
      if (!await canUseLine(context, plantId, lineId)) return apiJson({ error: 'You do not have access to this production line.' }, { status: 403 });
      const { data, error } = await getSupabaseAdmin().rpc('phase1_aggregate_with_event', {
        p_company_id: context.companyId, p_level: level,
        p_parent_code: parent, p_child_codes: children,
        p_action: 'ADD', p_reason: null, p_request_id: requestId, p_actor_id: context.userId,
        p_device_id: context.handsetId || null, p_plant_id: plantId, p_event_time: new Date().toISOString(),
      });
      if (error) {
        if (error.message.includes('AGGREGATION_NOT_FOUND')) return apiJson({ error: 'Parent or child code not found for this company' }, { status: 404 });
        if (error.message.includes('ALREADY_AGGREGATED')) return apiJson({ error: 'A child is already assigned to a parent' }, { status: 409 });
        if (error.message.includes('INCOMPATIBLE_PRODUCT')) return apiJson({ error: 'Child items have incompatible SKU, GTIN, batch, or expiry values' }, { status: 422 });
        if (error.message.includes('IDEMPOTENCY_CONFLICT')) return apiJson({ error: 'Request ID was reused with different aggregation details' }, { status: 409 });
        return apiJson({ error: 'Aggregation failed' }, { status: 500 });
      }
      const result = data as { child_count?: number; duplicate?: boolean };
      if (result?.child_count !== children.length) return apiJson({ error: 'Aggregation count mismatch' }, { status: 500 });
      await getSupabaseAdmin().from('traceability_events').update({ production_line_id: lineId })
        .eq('company_id', context.companyId).eq('event_type', 'aggregation').eq('request_id', requestId);
      return apiJson({ success: true, duplicate: Boolean(result.duplicate), [contract.count]: result.child_count, [contract.parent]: parent });
    } catch {
      return apiJson({ error: 'Aggregation failed' }, { status: 500 });
    }
  };
}
