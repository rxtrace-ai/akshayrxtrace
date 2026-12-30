import { NextResponse } from 'next/server';
import { recordPermissionDenied, writeAuditEvent } from '@/lib/audit';
import { hasPermission, type Phase1Context } from '@/lib/phase1/auth';
import {
  csvCell,
  loadReportRows,
  parseReportFilters,
  renderReportPdf,
  reportChecksum,
  ReportRequestError,
  resolveAuditScope,
} from '@/lib/phase44/reporting';

const REPORT_TITLES: Record<string, string> = {
  audit: 'Audit history', production: 'Production summary', aggregation: 'Aggregation summary',
  printing: 'Printing history', shipments: 'Shipment status', epcis: 'EPCIS exports',
  kenya: 'Kenya / TrustTags reconciliation', erp: 'ERP import results', exceptions: 'Exception report',
};

export async function handleReportExport(request: Request, context: Phase1Context, requestedReport?: string) {
  const suppliedRequestId = request.headers.get('x-request-id')?.trim() || '';
  const requestId = suppliedRequestId && suppliedRequestId.length <= 128 && /^[a-zA-Z0-9._:/-]+$/.test(suppliedRequestId)
    ? suppliedRequestId
    : crypto.randomUUID();
  const params = new URL(request.url).searchParams;
  let report = requestedReport || params.get('report') || 'audit';
  report = report.toLowerCase();
  if (!REPORT_TITLES[report]) {
    return NextResponse.json({ success: false, error: 'Choose a supported report type.', error_code: 'INVALID_REPORT_TYPE', request_id: requestId }, { status: 400 });
  }
  if (report === 'audit' && !hasPermission(context, 'audit.view')) {
    await recordPermissionDenied(context, 'audit.view', request);
    return NextResponse.json({ success: false, error: 'Your role cannot export audit history.', error_code: 'FORBIDDEN', request_id: requestId }, { status: 403 });
  }
  if (!hasPermission(context, 'export.reports')) {
    await recordPermissionDenied(context, 'export.reports', request);
    return NextResponse.json({ success: false, error: 'Your role cannot export reports.', error_code: 'FORBIDDEN', request_id: requestId }, { status: 403 });
  }

  const reportId = crypto.randomUUID();
  const format = (params.get('format') || 'csv').toLowerCase();
  if (format !== 'csv' && format !== 'pdf') {
    return NextResponse.json({ success: false, error: 'Choose CSV or PDF format.', error_code: 'INVALID_EXPORT_FORMAT', request_id: requestId }, { status: 400 });
  }
  try {
    const filters = parseReportFilters(params);
    filters.report = report;
    const scope = await resolveAuditScope(context);
    const rows = await loadReportRows({ context, scope, filters, report });
    const generatedAt = new Date().toISOString();
    const checksum = reportChecksum(rows);
    const appliedFilters = {
      report,
      from: filters.from,
      to: filters.to,
      company_id: context.companyId,
      plant_id: filters.plantId || null,
      line_id: filters.lineId || null,
      user_id: filters.actorId || null,
      role: filters.role || null,
      action: filters.action || null,
      action_group: filters.actionGroup || null,
      sku: filters.sku || null,
      batch: filters.batch || null,
      serial: filters.serial || null,
      sscc: filters.sscc || null,
      shipment_number: filters.shipmentNumber || null,
      resource_type: filters.resourceType || null,
      resource_id: filters.resourceId || null,
      status: filters.status || null,
      request_id: filters.requestId || null,
      event_type: filters.eventType || null,
      database_operation: filters.databaseOperation || null,
      search: filters.query || null,
    };
    const auditExport = async () => writeAuditEvent({
      context,
      action: 'report.exported',
      result: 'success',
      resourceType: 'report_export',
      resourceId: reportId,
      request,
      requestId,
      newState: { report, format, row_count: rows.length, checksum },
      metadata: {
        filters: appliedFilters,
        scope: {
          company_id: context.companyId,
          plant_ids: scope.wholeCompany ? [] : scope.plantIds,
          line_ids: scope.wholeCompany ? [] : scope.lineIds,
          whole_company: scope.wholeCompany,
        },
      },
    });
    const headers = {
      'X-Request-ID': requestId,
      'X-Report-ID': reportId,
      'X-Report-Checksum': checksum,
      'X-Report-Row-Count': String(rows.length),
      'Cache-Control': 'private, no-store',
    };
    if (format === 'pdf') {
      const bytes = await renderReportPdf({
        title: REPORT_TITLES[report], reportId, requestId, generatedBy: context.userId, generatedAt,
        filters, scope, rows, checksum, companyId: context.companyId, appliedFilters,
      });
      await auditExport();
      return new Response(bytes, {
        headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${report}-${reportId}.pdf"` },
      });
    }

    const metaHeaders = ['record_type', 'report_id', 'request_id', 'filters', 'generated_by', 'generated_at', 'company_id', 'plant_scope', 'line_scope', 'sha256_rows', 'row_count'];
    const lines = [metaHeaders.map(csvCell).join(',')];
    lines.push([
      'report_metadata', reportId, requestId, JSON.stringify(appliedFilters),
      context.userId, generatedAt, context.companyId,
      filters.plantId || (scope.wholeCompany ? 'all company plants' : scope.plantIds.join('|')),
      filters.lineId || (scope.wholeCompany ? 'all company lines' : scope.lineIds.join('|')),
      checksum, rows.length,
    ].map(csvCell).join(','));
    lines.push([
      'record_type', 'timestamp', 'company_id', 'plant_id', 'production_line_id', 'actor', 'actor_user_id', 'actor_role',
      'action', 'resource_type', 'resource_id', 'request_id', 'result', 'error_reason', 'previous_state', 'new_state', 'metadata', 'device_metadata',
    ].map(csvCell).join(','));
    for (const row of rows) {
      lines.push([
        'audit_event', row.created_at, row.company_id, row.plant_id, row.production_line_id, row.actor, row.actor_user_id,
        row.actor_role, row.action, row.resource_type, row.resource_id, row.request_id, row.status, row.error_reason,
        row.previous_state, row.new_state, row.metadata, row.device_metadata,
      ].map(csvCell).join(','));
    }
    await auditExport();
    return new Response(lines.join('\r\n'), {
      headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${report}-${reportId}.csv"` },
    });
  } catch (error) {
    if (error instanceof ReportRequestError) {
      return NextResponse.json({ success: false, error: error.message, error_code: error.code, request_id: requestId }, { status: error.status, headers: { 'X-Request-ID': requestId } });
    }
    try {
      await writeAuditEvent({
        context,
        action: 'report.export.failed',
        result: 'failed',
        resourceType: 'report_export',
        resourceId: reportId,
        request,
        requestId,
        newState: { report, format },
        errorReason: 'The report could not be generated.',
      });
    } catch {
      console.warn('phase44_report_export_failure_audit_failed', { report, requestId });
    }
    return NextResponse.json({ success: false, error: 'The report could not be generated. Please retry.', error_code: 'REPORT_GENERATION_FAILED', request_id: requestId }, { status: 500, headers: { 'X-Request-ID': requestId } });
  }
}
