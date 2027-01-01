import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Unit and SSCC generation Print Center actions', () => {
  it('passes the existing unit generation ID and selected context without regenerating', () => {
    const source = readFileSync('app/dashboard/code-generation/unit/page.tsx','utf8');
    expect(source).toContain('Print in Print Center');
    expect(source).toContain('generation_batch_id=${encodeURIComponent(latestGenerated.generationBatchId)}');
    expect(source).toContain('level=unit');
  });
  it('passes the existing SSCC generation ID and packaging context', () => {
    const source = readFileSync('app/dashboard/code-generation/sscc/page.tsx','utf8');
    expect(source).toContain('Print in Print Center');
    expect(source).toContain('generation_batch_id=${encodeURIComponent(latestSscc.generationBatchId)}');
  });
  it('opens a generated and imported batch table with a single printer refresh action and ten recent jobs',()=>{
    const source=readFileSync('app/dashboard/operations/print-center/page.tsx','utf8');
    expect(source).toContain('<CardTitle>Print batches</CardTitle>');
    expect(source).toContain('Select a generated or imported batch above.');
    expect(source).toContain('Load more batches');
    expect(source).toContain('Refresh Printers');
    expect(source).not.toContain('Detect Printers');
    expect(source).toContain('manifests.slice(0,10)');
  });
});
