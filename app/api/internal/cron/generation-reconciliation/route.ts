import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { reconcileStaleGenerationOperations } from '@/lib/codeGeneration/backgroundReconcile';

export const runtime = 'nodejs';

async function run(req: Request) {
  const secret = String(process.env.CRON_SECRET || process.env.INTERNAL_SYNC_TOKEN || '').trim();
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const result = await reconcileStaleGenerationOperations(getSupabaseAdmin());
  if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: 503 });
  return NextResponse.json({ success: true, ...result.summary });
}

export async function GET(req: Request) { return run(req); }
export async function POST(req: Request) { return run(req); }
