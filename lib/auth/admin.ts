// PHASE-1: Admin role verification utilities
// This module provides functions to check and enforce admin role requirements

import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { supabaseServer } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { headers } from 'next/headers';

function normalizeAdminRole(role: unknown): string {
  return String(role ?? '').trim().toLowerCase();
}

async function resolveAuthenticatedUser(): Promise<{
  userId: string | null;
  error?: NextResponse;
  source?: 'cookie' | 'authorization';
}> {
  try {
    const supabase = await supabaseServer();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (user?.id) {
      return { userId: user.id, source: 'cookie' };
    }

    const headersList = await headers();
    const authHeader = headersList.get('authorization') || headersList.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      if (token) {
        const admin = getSupabaseAdmin();
        const { data: { user: tokenUser }, error: tokenError } = await admin.auth.getUser(token);
        if (tokenUser?.id) {
          return { userId: tokenUser.id, source: 'authorization' };
        }
        if (tokenError) {
          console.warn('PHASE-1: Authorization bearer auth failed:', tokenError.message);
        }
      }
    }

    if (authError) {
      console.warn('PHASE-1: Cookie auth failed:', authError.message);
    }

    return {
      userId: null,
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  } catch (error) {
    console.error('PHASE-1: Error resolving authenticated user:', error);
    return {
      userId: null,
      error: NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    };
  }
}

/** Administrator access comes only from protected role membership. */
export async function isAdmin(userId: string): Promise<boolean> {
  return (await getAdminRole(userId)) !== null;
}

/**
 * PHASE-1: Get current user from session and check if admin
 */
export async function getCurrentUserIsAdmin(): Promise<{ isAdmin: boolean; userId: string | null; error?: NextResponse }> {
  try {
    const auth = await resolveAuthenticatedUser();
    if (auth.error || !auth.userId) {
      return {
        isAdmin: false,
        userId: null,
        error: auth.error || NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
      };
    }

    const adminStatus = await isAdmin(auth.userId);
    
    return {
      isAdmin: adminStatus,
      userId: auth.userId,
    };
  } catch (error) {
    console.error('PHASE-1: Error in getCurrentUserIsAdmin:', error);
    return {
      isAdmin: false,
      userId: null,
      error: NextResponse.json({ error: 'Internal server error' }, { status: 500 }),
    };
  }
}

/**
 * PHASE-1: Require admin role - throws error response if not admin
 * Use this in admin API routes to enforce admin access
 */
export async function requireAdmin(): Promise<{ userId: string; error?: NextResponse }> {
  const { isAdmin, userId, error } = await getCurrentUserIsAdmin();
  
  if (error) {
    return { userId: userId || '', error };
  }
  
  if (!isAdmin) {
    return {
      userId: userId || '',
      error: NextResponse.json(
        { 
          error: 'Forbidden', 
          message: 'Admin access required' 
        },
        { status: 403 }
      ),
    };
  }
  
  return { userId: userId! };
}

export async function getAdminRole(userId: string): Promise<string | null> {
  if (!userId) return null;
  try {
    const admin = getSupabaseAdmin();
    let result = await admin.from('admin_users')
      .select('user_id, role, role_name, is_active')
      .eq('user_id', userId).maybeSingle();
    // The verified baseline predates is_active. Only this specific missing-column
    // error permits the compatibility query; permission/network errors deny access.
    if (result.error && ['42703', 'PGRST204'].includes(result.error.code) &&
        result.error.message?.includes('is_active')) {
      result = await admin.from('admin_users')
        .select('user_id, role, role_name').eq('user_id', userId).maybeSingle();
    }
    if (result.error || !result.data || result.data.user_id !== userId) return null;
    const row = result.data as { role?: string; role_name?: string; is_active?: boolean };
    if (row.is_active === false) return null;
    const value = normalizeAdminRole(row.role_name || row.role);
    const role = value === 'superadmin' ? 'super_admin' : value;
    return ['super_admin', 'billing_admin', 'support_admin'].includes(role) ? role : null;
  } catch {
    return null;
  }
}

export async function requireAdminRole(
  allowedRoles: Array<'super_admin' | 'billing_admin' | 'support_admin'>
): Promise<{ userId: string; role: string | null; error?: NextResponse }> {
  const auth = await resolveAuthenticatedUser();
  if (auth.error || !auth.userId) {
    return {
      userId: auth.userId || '',
      role: null,
      error: auth.error || NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  const role = await getAdminRole(auth.userId);
  const normalized = normalizeAdminRole(role);
  const alias = normalized === 'superadmin' ? 'super_admin' : normalized;

  console.info('PHASE-1 admin role resolution', {
    userId: auth.userId,
    role_raw: role,
    role_normalized: alias || null,
    allowedRoles,
  });

  if (!alias) {
    return {
      userId: auth.userId,
      role: null,
      error: NextResponse.json(
        {
          error: 'FORBIDDEN',
          message: 'Admin access required',
        },
        { status: 403 }
      ),
    };
  }

  if (!allowedRoles.includes(alias as any)) {
    return {
      userId: auth.userId,
      role: alias || null,
      error: NextResponse.json(
        {
          error: 'Forbidden',
          message: `Requires role: ${allowedRoles.join(', ')}`,
        },
        { status: 403 }
      ),
    };
  }

  return { userId: auth.userId, role: alias || null };
}

export async function requireSuperAdmin(): Promise<{ userId: string; role: string | null; error?: NextResponse }> {
  return requireAdminRole(['super_admin']);
}
