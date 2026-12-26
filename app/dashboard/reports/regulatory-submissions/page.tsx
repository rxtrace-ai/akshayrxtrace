'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';

export default function RegulatorySubmissionsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { fetch('/api/regulatory/submissions', { cache: 'no-store' }).then(async (res) => { const out = await res.json(); if (!res.ok) throw new Error(out.error || 'Could not load submissions'); setItems(out.items || []); }).catch((e) => setError(e.message)); }, []);
  function download() { const content = JSON.stringify({ exported_at: new Date().toISOString(), live_submission_connected: false, items }, null, 2); const href = URL.createObjectURL(new Blob([content], { type: 'application/json' })); const link = document.createElement('a'); link.href = href; link.download = 'rxtrace-regulatory-reconciliation.json'; link.click(); URL.revokeObjectURL(href); }
  return <div className="mx-auto max-w-5xl space-y-6"><div className="flex items-start justify-between gap-3"><div><h1 className="text-3xl font-semibold">Regulatory Submissions</h1><p className="mt-1 text-sm text-gray-600">Submission payloads, responses, warnings and idempotent request history.</p></div><Button variant="outline" onClick={download}>Download reconciliation</Button></div><Alert className="border-amber-200 bg-amber-50"><AlertDescription>TrustTags live submission is not connected. These records are prepared or mock responses only and do not indicate regulatory acceptance.</AlertDescription></Alert>{error && <Alert><AlertDescription>{error}</AlertDescription></Alert>}<Card><CardHeader><CardTitle>Transaction history</CardTitle><CardDescription>{items.length} record(s)</CardDescription></CardHeader><CardContent className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b"><th className="p-2">Request ID</th><th className="p-2">Type</th><th className="p-2">Status</th><th className="p-2">Units/children</th><th className="p-2">Submitted</th></tr></thead><tbody>{items.map((item) => <tr key={item.id} className="border-b"><td className="p-2 font-mono">{item.request_id}</td><td className="p-2">{item.submission_type}</td><td className="p-2">{item.status}</td><td className="p-2">{item.request_payload?.children?.length ?? '—'}</td><td className="p-2">{new Date(item.submitted_at).toLocaleString()}</td></tr>)}</tbody></table>{!items.length && <p className="py-6 text-sm text-gray-500">No submissions recorded.</p>}</CardContent></Card></div>;
}
