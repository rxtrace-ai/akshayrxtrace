import { NextResponse } from 'next/server';
import { phase1Context } from '@/lib/phase1/auth';
import { recordPermissionDenied } from '@/lib/audit';
import {
  canViewAudit,
  loadAuditPage,
  parseReportFilters,
  ReportRequestError,
  resolveAuditScope,
} from '@/lib/phase44/reporting';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function requestId(request: Request): string {
  const supplied = request.headers.get('x-request-id')?.trim() || '';
  return supplied && supplied.length <= 128 && /^[a-zA-Z0-9._:/-]+$/.test(supplied) ? supplied : crypto.randomUUID();
}

export async function GET(request: Request) {
  const id = requestId(request);
  const { context, response } = await phase1Context(false, request);
  if (!context) return response!;
  if (!canViewAudit(context)) {
    await recordPermissionDenied(context, 'audit.view', request);
    return NextResponse.json({ success: false, error: 'Your role cannot view audit history.', error_code: 'FORBIDDEN', request_id: id }, { status: 403, headers: { 'x-request-id': id } });
  }

  try {
    const params = new URL(request.url).searchParams;
    const filters = parseReportFilters(params);
    const page = Math.max(1, Math.min(Number(params.get('page') || 1) || 1, 10000));
    const pageSize = Math.max(1, Math.min(Number(params.get('page_size') || 25) || 25, 100));
    const sort = params.get('sort') === 'asc' ? 'asc' : 'desc';
    const scope = await resolveAuditScope(context);
    const result = await loadAuditPage({ context, scope, filters, page, pageSize, sort });
    return NextResponse.json({
      success: true,
      ...result,
      page,
      page_size: pageSize,
      total_pages: Math.ceil(result.total / pageSize),
      filters,
      scope: { role: scope.role, whole_company: scope.wholeCompany, plant_ids: scope.wholeCompany ? [] : scope.plantIds, line_ids: scope.wholeCompany ? [] : scope.lineIds },
    }, { headers: { 'x-request-id': id } });
  } catch (error) {
    if (error instanceof ReportRequestError) {
      return NextResponse.json({ success: false, error: error.message, error_code: error.code, request_id: id }, { status: error.status, headers: { 'x-request-id': id } });
    }
    return NextResponse.json({ success: false, error: 'Unable to load activity right now. Please retry.', error_code: 'AUDIT_ACTIVITY_LOAD_FAILED', request_id: id }, { status: 500, headers: { 'x-request-id': id } });
  }
}
