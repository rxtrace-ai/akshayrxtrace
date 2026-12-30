import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const source = (relativePath: string) => readFileSync(resolve(root, relativePath), 'utf8');

describe('Phase 4.4 dashboard routes', () => {
  it.each([
    ['audit', 'app/dashboard/audit/page.tsx', '/api/audit/logs?'],
    ['analytics', 'app/dashboard/analytics/page.tsx', '/api/reports/operations?'],
  ])('has a directly loadable %s page wired to its Phase 4.4 API', (_name, routeFile, apiPath) => {
    expect(existsSync(resolve(root, routeFile))).toBe(true);
    const page = source(routeFile);
    expect(page).toContain('export default function');
    expect(page).toContain(apiPath);
  });

  it('loads audit activity from the append-only Phase 4.4 ledger', () => {
    expect(source('app/api/audit/logs/route.ts')).toContain('loadAuditPage');
    expect(source('lib/phase44/reporting.ts')).toContain("from('phase44_audit_events')");
    expect(source('app/api/reports/operations/route.ts')).toContain("rpc('phase44_operational_summary'");
  });
});
