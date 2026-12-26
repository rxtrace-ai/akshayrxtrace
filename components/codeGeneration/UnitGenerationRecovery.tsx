import React from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export function UnitGenerationRecovery({ requestId, status, generating, onCopy, onRetry }: {
  requestId: string;
  status: string;
  generating: boolean;
  onCopy: () => void;
  onRetry: () => void;
}) {
  return <Alert className="border-amber-300 bg-amber-50"><AlertDescription>
    <p className="font-medium">Generation request: {status}</p>
    <p className="mt-1 break-all font-mono text-sm" data-testid="unit-request-id">Request ID: {requestId}</p>
    <p className="mt-1 text-sm">This request is saved in this browser. Retry it before starting another batch.</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onCopy}>Copy Request ID</Button>
      <Button type="button" size="sm" disabled={generating} onClick={onRetry}>Retry with Same Request ID</Button>
    </div>
  </AlertDescription></Alert>;
}
