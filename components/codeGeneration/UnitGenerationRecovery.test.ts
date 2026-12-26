import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UnitGenerationRecovery } from './UnitGenerationRecovery';

describe('unit generation recovery UI', () => {
  it('shows the request ID, copy control and same-ID retry in reconciliation', () => {
    const html = renderToStaticMarkup(createElement(UnitGenerationRecovery, { requestId: 'request-123', status: 'reconciliation', generating: false, onCopy: () => {}, onRetry: () => {} }));
    expect(html).toContain('Request ID: request-123');
    expect(html).toContain('Copy Request ID');
    expect(html).toContain('Retry with Same Request ID');
  });
});
