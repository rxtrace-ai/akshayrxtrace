import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { hasPermission, phase1Context } from '@/lib/phase1/auth';
import { parseReportFilters, ReportRequestError, resolveAuditScope } from '@/lib/phase44/reporting';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function requestId(request: Request) {
  const value = request.headers.get('x-request-id')?.trim() || '';
  return value && value.length <= 128 && /^[a-zA-Z0-9._:/-]+$/.test(value) ? value : crypto.randomUUID();
}

export async function GET(request: Request) {
  const id = requestId(request);
  const { context, response } = await phase1Context(false, request);
  if (!context) return response!;
  const allowed = ['audit.view', 'export.reports', 'codes.generate', 'aggregation.perform', 'print.execute', 'sku.view']
    .some((permission) => hasPermission(context, permission as Parameters<typeof hasPermission>[1]));
  if (!allowed) return NextResponse.json({ success: false, error: 'Your role cannot view operational summaries.', error_code: 'FORBIDDEN', request_id: id }, { status: 403 });

  try {
    const params = new URL(request.url).searchParams;
    const filters = parseReportFilters(params);
    if (filters.companyId && filters.companyId !== context.companyId) {
      return NextResponse.json({ success: false, error: 'You do not have access to that company.', error_code: 'FORBIDDEN', request_id: id }, { status: 403 });
    }
    const scope = await resolveAuditScope(context);
    const role = scope.role;
    const includeCompanyScope = scope.wholeCompany && !filters.plantId && !filters.lineId;
    if (filters.plantId && !includeCompanyScope && !scope.plantIds.includes(filters.plantId)) {
      return NextResponse.json({ success: false, error: 'You do not have access to this plant.', error_code: 'PLANT_ACCESS_DENIED', request_id: id }, { status: 403 });
    }
    if (filters.lineId && !includeCompanyScope && !scope.lineIds.includes(filters.lineId)) {
      return NextResponse.json({ success: false, error: 'You do not have access to this production line.', error_code: 'LINE_ACCESS_DENIED', request_id: id }, { status: 403 });
    }
    if (filters.plantId && filters.lineId) {
      const { data: line, error: lineError } = await getSupabaseAdmin().from('plant_production_lines')
        .select('id').eq('company_id', context.companyId).eq('plant_id', filters.plantId)
        .eq('id', filters.lineId).eq('is_active', true).maybeSingle();
      if (lineError) throw new Error('Unable to verify report access.');
      if (!line) return NextResponse.json({ success: false, error: 'You do not have access to this production line.', error_code: 'LINE_ACCESS_DENIED', request_id: id }, { status: 403 });
    }
    const lineScopedRole = role === 'line_supervisor' || role === 'operator';
    const plantIds = filters.lineId || lineScopedRole ? [] : filters.plantId ? [filters.plantId] : scope.plantIds;
    const lineIds = filters.lineId ? [filters.lineId] : lineScopedRole ? scope.lineIds : [];
    const { data, error } = await getSupabaseAdmin().rpc('phase44_operational_summary', {
      p_company_id: context.companyId,
      p_from: filters.from,
      p_to: filters.to,
      p_plant_ids: plantIds,
      p_line_ids: lineIds,
      p_include_company_scope: includeCompanyScope,
      p_filter_plant_id: filters.plantId || null,
      p_filter_line_id: filters.lineId || null,
    });
    if (error) throw new Error('summary unavailable');
    return NextResponse.json({
      success: true,
      role,
      summary: data,
      filters,
      scope: { whole_company: includeCompanyScope, plant_ids: includeCompanyScope ? [] : plantIds, line_ids: includeCompanyScope ? [] : lineIds },
    }, { headers: { 'x-request-id': id, 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof ReportRequestError) {
      return NextResponse.json({ success: false, error: error.message, error_code: error.code, request_id: id }, { status: error.status, headers: { 'x-request-id': id } });
    }
    return NextResponse.json({ success: false, error: 'Unable to load operational reporting right now. Please retry.', error_code: 'OPERATIONS_REPORT_LOAD_FAILED', request_id: id }, { status: 500, headers: { 'x-request-id': id } });
  }
}
