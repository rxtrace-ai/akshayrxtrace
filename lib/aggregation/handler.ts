import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { resolveCompanyIdFromRequest } from '@/lib/company/resolve';

const contracts = {
  unit: { parent: 'box_sscc', children: 'unit_serials', count: 'aggregated_units' },
  box: { parent: 'carton_sscc', children: 'box_sscc_list', count: 'aggregated_boxes' },
  carton: { parent: 'pallet_sscc', children: 'carton_sscc_list', count: 'aggregated_cartons' },
} as const;

export function aggregationHandler(level: keyof typeof contracts) {
  return async function POST(req: Request) {
    try {
      const companyId = await resolveCompanyIdFromRequest(req);
      if (!companyId) return apiJson({ error: 'Unauthorized' }, { status: 401 });
      const body = await req.json().catch(() => null);
      const contract = contracts[level];
      const parent = body?.[contract.parent];
      const children = body?.[contract.children];
      if (typeof parent !== 'string' || !parent.trim() || !Array.isArray(children) ||
          children.length === 0 || children.length > 1000 ||
          children.some(code => typeof code !== 'string' || !code.trim()) ||
          new Set(children).size !== children.length) {
        return apiJson({ error: 'Unique, non-empty parent and child codes are required (maximum 1000 children)' }, { status: 400 });
      }
      const { data, error } = await getSupabaseAdmin().rpc('phase0_aggregate', {
        p_company_id: companyId, p_level: level,
        p_parent_code: parent, p_child_codes: children,
      });
      if (error) {
        if (error.message.includes('AGGREGATION_NOT_FOUND')) return apiJson({ error: 'Parent or child code not found' }, { status: 404 });
        if (error.message.includes('ALREADY_AGGREGATED')) return apiJson({ error: 'A child is already assigned to another parent' }, { status: 409 });
        return apiJson({ error: 'Aggregation failed' }, { status: 500 });
      }
      if (data !== children.length) return apiJson({ error: 'Aggregation count mismatch' }, { status: 500 });
      return apiJson({ success: true, [contract.count]: data, [contract.parent]: parent });
    } catch {
      return apiJson({ error: 'Aggregation failed' }, { status: 500 });
    }
  };
}
