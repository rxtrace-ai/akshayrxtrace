import { NextResponse } from 'next/server';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUsePlant, getCurrentUserRole, hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';
import { sendInviteEmail } from '@/lib/email';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'seats.manage')) return permissionError('FORBIDDEN', 'Your role does not allow invitation management.', 403, req);
  const invitationId = String((await ctx.params).id || '').trim();
  if (!invitationId) return apiJson({ error: 'Invitation not found.' }, { status: 400 });
  const admin = getSupabaseAdmin();
  if (getCurrentUserRole(context) === 'plant_manager') {
    const { data: invitation, error } = await admin.from('seat_invitations').select('id,seat_id,status').eq('company_id', context.companyId).eq('id', invitationId).maybeSingle();
    if (error) return apiJson({ error: 'Unable to check invitation access.' }, { status: 500 });
    if (!invitation || invitation.status !== 'pending') return apiJson({ error: 'This invitation is no longer pending.' }, { status: 409 });
    const { data: target, error: targetError } = await admin.from('seats').select('id,role,status').eq('company_id', context.companyId).eq('id', invitation.seat_id).maybeSingle();
    if (targetError) return apiJson({ error: 'Unable to check invitation access.' }, { status: 500 });
    if (!target || target.status !== 'pending' || !['operator', 'line_supervisor'].includes(String(target.role))) return permissionError('FORBIDDEN', 'Plant Managers can resend invitations only for Operators and Line Supervisors.', 403, req);
    const { data: assignments, error: assignmentError } = await admin.from('seat_plant_assignments').select('plant_id').eq('company_id', context.companyId).eq('seat_id', target.id).eq('status', 'pending');
    if (assignmentError) return apiJson({ error: 'Unable to check invitation plant assignments.' }, { status: 500 });
    if (!assignments?.length) return permissionError('FORBIDDEN', 'This invitation has no assigned plant in your area.', 403, req);
    for (const assignment of assignments) if (!await canUsePlant(context, assignment.plant_id)) return permissionError('FORBIDDEN', 'You can resend invitations only for your assigned plants.', 403, req);
  }
  const { data, error } = await admin.rpc('resend_seat_invitation_atomic', {
    p_company_id: context.companyId, p_actor_user_id: context.userId, p_invitation_id: invitationId,
  });
  if (error) {
    const detail = String(error.message || '');
    if (/FORBIDDEN/.test(detail)) return permissionError('FORBIDDEN', 'You do not have permission to resend this invitation.', 403, req);
    if (/INVITATION_NOT_PENDING/.test(detail)) return apiJson({ error: 'This invitation is no longer pending.' }, { status: 409 });
    console.error('Seat invitation resend failed', { companyId: context.companyId, invitationId, code: error.code });
    return apiJson({ error: 'Unable to resend this invitation right now.' }, { status: 500 });
  }
  const result = Array.isArray(data) ? data[0] : data;
  const { data: company } = await admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle();
  const appUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin).replace(/\/+$/, '');
  const path = String(result?.invite_url || '');
  const invitationLink = /^https?:\/\//.test(path) ? path : `${appUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  let deliveryStatus: 'sent' | 'failed' = 'failed';
  try {
    const mail = await sendInviteEmail({ to: String(result?.email || ''), companyName: String(company?.company_name || 'Your Company'), inviteUrl: invitationLink });
    if (mail?.success) deliveryStatus = 'sent';
  } catch (mailError) { console.error('Seat invitation resend delivery failed', mailError); }
  return apiJson({ success: true, message: deliveryStatus === 'sent' ? 'Invitation resent successfully.' : 'Invitation link refreshed; copy it and share it with the user.', invitationId: result?.invitation_id, invitationStatus: 'pending', deliveryStatus, invitationLink });
}
