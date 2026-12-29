import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'plants.manage')) return permissionError('FORBIDDEN', 'Your role does not allow plant management.', 403, req);
  const plantId = String((await ctx.params).id || '').trim();
  if (!plantId) return apiJson({ error: 'Choose a plant to activate.' }, { status: 400 });
  const { data, error } = await getSupabaseAdmin().rpc('reactivate_plant_atomic', {
    p_company_id: context.companyId, p_actor_user_id: context.userId, p_plant_id: plantId,
  });
  if (error) {
    const message = String(error.message || '');
    if (message.includes('PLANT_NOT_FOUND')) return apiJson({ error: 'Plant not found in this company.' }, { status: 404 });
    if (message.includes('FORBIDDEN')) return permissionError('FORBIDDEN', 'You do not have access to activate this plant.', 403, req);
    if (message.includes('COMPANY_FROZEN')) return apiJson({ error: 'Company access is paused. Contact a Company Admin.' }, { status: 403 });
    if (message.includes('PLANT_QUOTA_EXCEEDED') || message.includes('TRIAL_EXPIRED')) return apiJson({ error: 'Plant activation is unavailable under the current subscription.' }, { status: 403 });
    console.error('Plant activation failed', { companyId: context.companyId, plantId, code: error.code });
    return apiJson({ error: 'Unable to activate this plant right now.' }, { status: 500 });
  }
  const result = Array.isArray(data) ? data[0] : data;
  return apiJson({ success: true, plant: result?.plant, already_active: Boolean(result?.already_active) });
}
