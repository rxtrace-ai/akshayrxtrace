import { phase1Context } from '@/lib/phase1/auth';
import { handleReportExport } from '@/lib/phase44/export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { context, response } = await phase1Context(false, request);
  if (!context) return response!;
  return handleReportExport(request, context);
}
