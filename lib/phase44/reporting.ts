import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  getAccessiblePlantLineIds,
  getCurrentUserRole,
  hasPermission,
  type Phase1Context,
} from '@/lib/phase1/auth';

export const AUDIT_COLUMNS = [
  'id', 'company_id', 'actor', 'actor_user_id', 'actor_role', 'action', 'status', 'integration_system',
  'plant_id', 'production_line_id', 'resource_type', 'resource_id', 'request_id', 'previous_state',
  'new_state', 'error_reason', 'metadata', 'device_metadata', 'created_at',
].join(',');

export type ReportFilters = {
  from: string;
  to: string;
  action: string;
  sku: string;
  batch: string;
  serial: string;
  sscc: string;
  shipmentNumber: string;
  actionGroup: string;
  resourceType: string;
  resourceId: string;
  actorId: string;
  role: string;
  status: 'success' | 'failed' | '';
  requestId: string;
  eventType: string;
  databaseOperation: string;
  query: string;
  companyId: string;
  plantId: string;
  lineId: string;
  report: string;
};

export type AuditScope = {
  role: string;
  plantIds: string[];
  lineIds: string[];
  wholeCompany: boolean;
};

export class ReportRequestError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = 'INVALID_REPORT_FILTER') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function toIsoBound(value: string, endOfDay: boolean): string | null {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`)
    : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function boundedText(value: string | null, max: number): string {
  return (value || '').trim().slice(0, max);
}

function searchValue(params: URLSearchParams, key: string): string {
  const rawValue = boundedText(params.get(key), 120);
  const value = rawValue.replace(/[(),.*%\\]/g, '').trim();
  if (rawValue && !value) throw new ReportRequestError('Enter a valid product, batch, serial, SSCC, or shipment value.');
  return value;
}

export function parseReportFilters(params: URLSearchParams, now = new Date()): ReportFilters {
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const fromValue = params.get('from') || defaultFrom;
  const toValue = params.get('to') || now.toISOString();
  const from = toIsoBound(fromValue, false);
  const to = toIsoBound(toValue, true);
  if (!from || !to) throw new ReportRequestError('Choose valid start and end dates.');
  if (new Date(from).getTime() > new Date(to).getTime()) throw new ReportRequestError('The start date must be before the end date.');
  if (new Date(to).getTime() - new Date(from).getTime() > 90 * 24 * 60 * 60 * 1000) {
    throw new ReportRequestError('Choose a date range of 90 days or less.');
  }
  const query = searchValue(params, 'q');
  const status = boundedText(params.get('status'), 20).toLowerCase();
  if (status && status !== 'success' && status !== 'failed') throw new ReportRequestError('Choose success or failure for the result filter.');
  const role = boundedText(params.get('role'), 80).toLowerCase();
  if (role && !['company_admin', 'plant_manager', 'line_supervisor', 'operator', 'auditor', 'viewer'].includes(role)) {
    throw new ReportRequestError('Choose a valid role filter.');
  }
  const databaseOperation = boundedText(params.get('database_operation'), 12).toUpperCase();
  if (databaseOperation && !['INSERT', 'UPDATE', 'DELETE'].includes(databaseOperation)) {
    throw new ReportRequestError('Choose a valid database operation.');
  }
  return {
    from, to,
    action: boundedText(params.get('action'), 160),
    sku: searchValue(params, 'sku'),
    batch: searchValue(params, 'batch'),
    serial: searchValue(params, 'serial'),
    sscc: searchValue(params, 'sscc'),
    shipmentNumber: searchValue(params, 'shipment_number'),
    actionGroup: boundedText(params.get('action_group'), 40).toLowerCase(),
    resourceType: boundedText(params.get('resource_type'), 120),
    resourceId: boundedText(params.get('resource_id'), 256),
    actorId: boundedText(params.get('user_id'), 80),
    role,
    status: status as ReportFilters['status'],
    requestId: boundedText(params.get('request_id'), 128),
    eventType: boundedText(params.get('event_type'), 120),
    databaseOperation,
    query,
    companyId: boundedText(params.get('company_id'), 80),
    plantId: boundedText(params.get('plant_id'), 80),
    lineId: boundedText(params.get('line_id'), 80),
    report: boundedText(params.get('report'), 40).toLowerCase(),
  };
}

export async function resolveAuditScope(context: Phase1Context): Promise<AuditScope> {
  const role = getCurrentUserRole(context);
  let access = await getAccessiblePlantLineIds(context);
  if (role === 'auditor') {
    const admin = getSupabaseAdmin();
    const [plants, lines] = await Promise.all([
      admin.from('plants').select('id').eq('company_id', context.companyId).eq('status', 'active'),
      admin.from('plant_production_lines').select('id').eq('company_id', context.companyId).eq('is_active', true),
    ]);
    if (plants.error || lines.error) throw new Error('Unable to verify report access.');
    access = {
      plantIds: (plants.data || []).map((plant: { id: string }) => plant.id),
      lineIds: (lines.data || []).map((line: { id: string }) => line.id),
    };
  }
  return {
    role: role || 'unknown',
    plantIds: access.plantIds,
    lineIds: access.lineIds,
    wholeCompany: role === 'company_admin' || role === 'auditor',
  };
}

function applyReportCategory(query: any, report: string): any {
  switch (report) {
    case 'production': return query.eq('resource_type', 'code_generation_batches');
    case 'aggregation': return query.or('resource_type.eq.aggregation_sessions,resource_type.eq.aggregation_scan_events,resource_type.eq.aggregation_session_events,action.ilike.aggregation.%');
    case 'printing': return query.in('resource_type', ['print_manifests', 'print_manifest_events', 'label_dispositions']);
    case 'shipments': return query.eq('resource_type', 'shipments');
    case 'epcis': return query.eq('resource_type', 'regulatory_export_manifests').ilike('action', 'regulatory.export.epcis%');
    case 'kenya': return query.or('resource_type.eq.regulatory_import_sessions,action.ilike.regulatory.export.trusttags_csv%');
    case 'erp': return query.or('action.in.(ERP_UNIT_INGEST,ERP_SSCC_INGEST,erp.import.completed,erp.import.failed),action.ilike.erp.import.unit.%,action.ilike.erp.import.sscc.%');
    case 'exceptions': return query.or('status.eq.failed,action.eq.permission.denied');
    case 'audit':
    case 'operations':
    case '': return query;
    default: throw new ReportRequestError('Choose a supported report type.');
  }
}

export function buildAuditQuery(
  filters: ReportFilters,
  context: Phase1Context,
  scope: AuditScope,
  options: { count?: boolean; report?: string } = {},
  searchResourceIds: string[] = [],
) {
  const admin = getSupabaseAdmin();
  if (filters.companyId && filters.companyId !== context.companyId) {
    throw new ReportRequestError('You do not have access to that company.', 403, 'FORBIDDEN');
  }
  if (filters.actorId && !/^[0-9a-f-]{36}$/i.test(filters.actorId)) throw new ReportRequestError('Choose a valid user.');
  if (filters.plantId && !scope.plantIds.includes(filters.plantId)) {
    throw new ReportRequestError('You do not have access to this plant.', 403, 'PLANT_ACCESS_DENIED');
  }
  if (filters.lineId && !scope.lineIds.includes(filters.lineId)) {
    throw new ReportRequestError('You do not have access to this production line.', 403, 'LINE_ACCESS_DENIED');
  }

  let query: any = admin.from('phase44_audit_events').select(AUDIT_COLUMNS, options.count ? { count: 'exact' } : undefined)
    .eq('company_id', context.companyId).gte('created_at', filters.from).lte('created_at', filters.to);
  const report = options.report || filters.report;
  query = applyReportCategory(query, report);
  if (filters.action) query = query.eq('action', filters.action);
  const actionGroupPrefixes: Record<string, string> = {
    generation: 'generation.', aggregation: 'aggregation.', shipment: 'shipment.', printing: 'printing.',
    regulatory: 'regulatory.', erp: 'erp.', user: 'user.', security: 'permission.',
  };
  if (filters.actionGroup) {
    const prefix = actionGroupPrefixes[filters.actionGroup];
    if (!prefix) throw new ReportRequestError('Choose a supported action group.');
    query = query.ilike('action', `${prefix}%`);
  }
  if (filters.sku) query = query.or(`search_text.ilike.%${filters.sku}%,metadata->>sku_code.eq.${filters.sku}`);
  if (filters.batch) query = query.or(`search_text.ilike.%${filters.batch}%,metadata->>batch.eq.${filters.batch}`);
  if (filters.serial) query = query.or([`search_text.ilike.%${filters.serial}%`, `resource_id.eq.${filters.serial}`, `metadata->>serial.eq.${filters.serial}`, ...searchResourceIds.map((id) => `resource_id.eq.${id}`)].join(','));
  if (filters.sscc) query = query.or([`search_text.ilike.%${filters.sscc}%`, `resource_id.eq.${filters.sscc}`, `metadata->>sscc.eq.${filters.sscc}`, ...searchResourceIds.map((id) => `resource_id.eq.${id}`)].join(','));
  if (filters.shipmentNumber) query = query.or(`search_text.ilike.%${filters.shipmentNumber}%,metadata->>shipment_number.eq.${filters.shipmentNumber}`);
  if (filters.resourceType) query = query.eq('resource_type', filters.resourceType);
  if (filters.resourceId) query = query.eq('resource_id', filters.resourceId);
  if (filters.actorId) query = query.eq('actor_user_id', filters.actorId);
  if (filters.role) query = query.eq('actor_role', filters.role);
  if (filters.status) query = query.eq('status', filters.status);
  if (filters.requestId) query = query.eq('request_id', filters.requestId);
  if (filters.eventType) query = query.filter('metadata->>event_type', 'eq', filters.eventType);
  if (filters.databaseOperation === 'INSERT') query = query.is('previous_state', null).not('new_state', 'is', null);
  if (filters.databaseOperation === 'UPDATE') query = query.not('previous_state', 'is', null).not('new_state', 'is', null);
  if (filters.databaseOperation === 'DELETE') query = query.not('previous_state', 'is', null).is('new_state', null);
  if (filters.query) {
    const searchTerms = [`resource_id.ilike.%${filters.query}%`, `search_text.ilike.%${filters.query}%`, ...searchResourceIds.map((id) => `resource_id.eq.${id}`)];
    query = query.or(searchTerms.join(','));
  }

  if (filters.plantId) query = query.eq('plant_id', filters.plantId);
  if (filters.lineId) query = query.eq('production_line_id', filters.lineId);
  if (!filters.lineId && !scope.wholeCompany && (scope.role === 'line_supervisor' || scope.role === 'operator')) {
    if (scope.lineIds.length) query = query.in('production_line_id', scope.lineIds);
    else query = query.eq('id', '00000000-0000-0000-0000-000000000000');
  } else if (!filters.plantId && !filters.lineId && !scope.wholeCompany) {
    if (scope.role === 'line_supervisor' || scope.role === 'operator') {
      if (!scope.lineIds.length) query = query.eq('id', '00000000-0000-0000-0000-000000000000');
      else query = query.in('production_line_id', scope.lineIds);
    } else if (scope.plantIds.length) query = query.in('plant_id', scope.plantIds);
    else query = query.eq('id', '00000000-0000-0000-0000-000000000000');
  }
  return query;
}

const SECRET_KEYS = /password|token|credential|secret|authorization|cookie|file_content|request_payload|response_payload|source_row/i;

export function safeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[omitted]';
  if (Array.isArray(value)) return value.slice(0, 100).map((entry) => safeAuditValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (!SECRET_KEYS.test(key)) result[key] = safeAuditValue(child, depth + 1);
    }
    return result;
  }
  if (typeof value === 'string') return value.slice(0, 2000);
  return value;
}

export function shapeAuditRow(row: Record<string, any>) {
  return {
    ...row,
    metadata: safeAuditValue(row.metadata || {}),
    previous_state: safeAuditValue(row.previous_state),
    new_state: safeAuditValue(row.new_state),
    device_metadata: safeAuditValue(row.device_metadata || {}),
  };
}

export async function loadAuditPage(params: {
  context: Phase1Context;
  scope: AuditScope;
  filters: ReportFilters;
  page: number;
  pageSize: number;
  sort: 'asc' | 'desc';
  report?: string;
}) {
  const offset = (params.page - 1) * params.pageSize;
  const searchIds = await findSearchResourceIds(params.context.companyId, [params.filters.query, params.filters.serial, params.filters.sscc]);
  const query = buildAuditQuery(params.filters, params.context, params.scope, { count: true, report: params.report }, searchIds)
    .order('created_at', { ascending: params.sort === 'asc' })
    .order('id', { ascending: params.sort === 'asc' })
    .range(offset, offset + params.pageSize - 1);
  const { data, count, error } = await query;
  if (error) throw new Error('Unable to load activity right now.');
  return { items: (data || []).map(shapeAuditRow), total: count || 0 };
}

export function csvCell(value: unknown): string {
  let normalized = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  if (/^[\s]*[=+\-@]/.test(normalized)) normalized = `'${normalized}`;
  return `"${normalized.replace(/"/g, '""')}"`;
}

export function reportChecksum(rows: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export async function loadReportRows(params: {
  context: Phase1Context;
  scope: AuditScope;
  filters: ReportFilters;
  report: string;
}) {
  const searchIds = await findSearchResourceIds(params.context.companyId, [params.filters.query, params.filters.serial, params.filters.sscc]);
  const query = buildAuditQuery(params.filters, params.context, params.scope, { count: true, report: params.report }, searchIds)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, 4999);
  const { data, count, error } = await query;
  if (error) throw new Error('The report could not be generated. Please retry.');
  if ((count || 0) > 5000) throw new ReportRequestError('This report contains more than 5,000 rows. Narrow the date range or filters.', 413, 'REPORT_TOO_LARGE');
  return (data || []).map(shapeAuditRow);
}

async function findSearchResourceIds(companyId: string, values: string[]): Promise<string[]> {
  const uniqueValues = [...new Set(values.filter(Boolean))];
  if (!uniqueValues.length) return [];
  const admin = getSupabaseAdmin();
  const lookups = await Promise.all(uniqueValues.flatMap((value) => [
    admin.from('labels_units').select('generation_batch_id').eq('company_id', companyId).eq('serial', value).maybeSingle(),
    admin.from('boxes').select('generation_batch_id').eq('company_id', companyId).eq('sscc', value).maybeSingle(),
    admin.from('cartons').select('generation_batch_id').eq('company_id', companyId).eq('sscc', value).maybeSingle(),
    admin.from('pallets').select('generation_batch_id').eq('company_id', companyId).eq('sscc', value).maybeSingle(),
  ]));
  return [...new Set(lookups.map((result) => result.data?.generation_batch_id).filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))];
}

export async function renderReportPdf(params: {
  title: string;
  reportId: string;
  requestId: string;
  generatedBy: string;
  generatedAt: string;
  filters: ReportFilters;
  appliedFilters: Record<string, string | null>;
  scope: AuditScope;
  companyId: string;
  rows: Record<string, any>[];
  checksum: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  return await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
    const chunks: Uint8Array[] = [];
    doc.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => {
      const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
      const output = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
      resolve(output as Uint8Array<ArrayBuffer>);
    });

    doc.fontSize(18).text(params.title);
    doc.moveDown(0.3).fontSize(8)
      .text(`Report ID: ${params.reportId}  |  Request ID: ${params.requestId}`)
      .text(`Generated by: ${params.generatedBy}  |  Generated at: ${params.generatedAt}`)
      .text(`Company: ${params.companyId}  |  Scope: ${params.scope.wholeCompany ? 'All accessible company scope' : params.scope.plantIds.join(', ') || 'Assigned line scope'}`)
      .text(`Plant: ${params.filters.plantId || 'All accessible'}  |  Line: ${params.filters.lineId || 'All accessible'}  |  From: ${params.filters.from}  |  To: ${params.filters.to}`)
      .text(`Applied filters: ${JSON.stringify(params.appliedFilters)}`)
      .text(`Rows: ${params.rows.length}  |  SHA-256 of report rows: ${params.checksum}`);
    doc.moveDown();
    const maxRows = Math.min(params.rows.length, 5000);
    for (let index = 0; index < maxRows; index++) {
      const row = params.rows[index];
      const timestamp = String(row.created_at || '').replace('T', ' ').slice(0, 19);
      const actor = row.actor_role ? `${row.actor || 'System'} (${row.actor_role})` : row.actor || 'System';
      const details = [row.action, row.resource_type, row.resource_id, row.status, row.request_id].filter(Boolean).join(' | ');
      doc.fontSize(7).text(`${timestamp}  ${actor}  ${details}`, { width: 760 });
      if (doc.y > 520 && index < maxRows - 1) doc.addPage();
    }
    doc.end();
  });
}

export function canViewAudit(context: Phase1Context): boolean {
  return hasPermission(context, 'audit.view');
}

export function canExportReports(context: Phase1Context): boolean {
  return hasPermission(context, 'export.reports');
}
