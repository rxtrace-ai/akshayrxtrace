import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { resolveCompanyForUser } from '@/lib/company/resolve';
import { verifyDeviceAuthToken } from '@/lib/handset-v2/auth';

export type Phase1Context = { userId: string; companyId: string; isOwner: boolean; seatRole: string | null; handsetId?: string };

export async function phase1Context(ownerOnly = false): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  const auth = await supabaseServer();
  const { data: { user }, error } = await auth.auth.getUser();
  if (error || !user) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  const admin = getSupabaseAdmin();
  const resolved = await resolveCompanyForUser(admin, user.id, 'id');
  if (!resolved) return { response: NextResponse.json({ error: 'Company membership required' }, { status: 403 }) };
  if (ownerOnly && !resolved.isOwner) return { response: NextResponse.json({ error: 'Company owner access required' }, { status: 403 }) };
  let seatRole: string | null = null;
  if (!resolved.isOwner) {
    const { data: seat } = await admin.from('seats').select('role').eq('company_id', resolved.companyId).eq('user_id', user.id).eq('status', 'active').eq('active', true).maybeSingle();
    seatRole = String(seat?.role || '').toLowerCase() || null;
  }
  return { context: { userId: user.id, companyId: resolved.companyId, isOwner: resolved.isOwner, seatRole } };
}

export async function phase1ScanContext(req: Request): Promise<{ context?: Phase1Context; response?: NextResponse }> {
  try {
    const device = await verifyDeviceAuthToken(req.headers.get('authorization'));
    if (device.ok) return { context: { userId: device.handsetId, companyId: device.companyId, isOwner: false, seatRole: 'operator', handsetId: device.handsetId } };
  } catch {
    // Keep the existing cookie-authenticated user path available when device auth is not configured.
  }
  return phase1Context(false);
}

export async function canUsePlant(context: Phase1Context, plantId: string | null): Promise<boolean> {
  if (context.handsetId) return !plantId;
  if (!context.isOwner && context.seatRole !== 'admin' && context.seatRole !== 'operator') return false;
  if (!plantId) return context.isOwner || context.seatRole === 'admin' || context.seatRole === 'operator';
  const admin = getSupabaseAdmin();
  const { data: plant, error } = await admin.from('plants').select('id').eq('id', plantId).eq('company_id', context.companyId).maybeSingle();
  if (error || !plant) return false;
  if (context.isOwner || context.seatRole === 'admin') return true;
  const { data: seat } = await admin.from('seats').select('id').eq('company_id', context.companyId).eq('user_id', context.userId).eq('status', 'active').eq('active', true).maybeSingle();
  if (!seat?.id) return false;
  const { data: assignment } = await admin.from('seat_plant_assignments').select('id').eq('company_id', context.companyId).eq('seat_id', seat.id).eq('plant_id', plantId).eq('status', 'active').maybeSingle();
  return Boolean(assignment);
}
