import { NextResponse } from 'next/server';
import { getCurrentUserIsAdmin } from '@/lib/auth/admin';

export const dynamic = 'force-dynamic';

export async function GET() {
  const result = await getCurrentUserIsAdmin();
  if (result.error) return result.error;
  return NextResponse.json({ isAdmin: result.isAdmin }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
