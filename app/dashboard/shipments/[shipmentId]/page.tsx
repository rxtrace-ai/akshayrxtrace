'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { ShipmentContentSnapshot } from '@/lib/traceability/shipment-documents';
import { QRCodeSVG } from 'qrcode.react';

export default function ShipmentDetailsPage() {
  const params = useParams<{ shipmentId: string }>();
  const shipmentId = String(params.shipmentId || '');
  const [snapshot, setSnapshot] = useState<ShipmentContentSnapshot | null>(null);
  const [shipmentStatus, setShipmentStatus] = useState('');
  const [status, setStatus] = useState('Loading shipment details…');

  useEffect(() => {
    let active = true;
    fetch(`/api/shipments/${encodeURIComponent(shipmentId)}/documents`, { cache: 'no-store' }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.errors?.[0] || 'Shipment details are unavailable.');
      if (active) { setSnapshot(body.data.snapshot); setShipmentStatus(body.data.shipment.status); setStatus(''); }
    }).catch((error) => { if (active) setStatus(error instanceof Error ? error.message : 'Shipment details are unavailable.'); });
    return () => { active = false; };
  }, [shipmentId]);

  if (!snapshot) return <main className="mx-auto max-w-5xl space-y-4"><Button asChild variant="outline"><Link href="/dashboard/shipments">Back to Shipment Tracking</Link></Button><Alert><AlertDescription>{status}</AlertDescription></Alert></main>;
  const manifestQr = JSON.stringify({ type: 'rxtrace-shipment-manifest', shipment_id: shipmentId, shipment_number: snapshot.shipment.number });
  return <main className="mx-auto max-w-5xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-semibold">Shipment {snapshot.shipment.number}</h1><p className="mt-1 text-sm text-gray-600">Shipment details from the immutable content snapshot.</p></div><div className="flex gap-2"><Button asChild variant="outline"><Link href="/dashboard/shipments">Shipment Tracking</Link></Button><Button asChild><Link href={`/dashboard/operations/print-center?shipment_id=${encodeURIComponent(shipmentId)}`}>Manifest & labels</Link></Button></div></div>
    <Card><CardHeader><CardTitle>Shipment details</CardTitle></CardHeader><CardContent className="grid gap-4 text-sm md:grid-cols-2"><div><strong>Status</strong><div className="capitalize">{shipmentStatus || 'draft'}</div></div><div><strong>Shipment date</strong><div>{snapshot.shipment.date}</div></div><div><strong>Invoice reference</strong><div>{snapshot.shipment.invoiceReference || '—'}</div></div><div><strong>Order reference</strong><div>{snapshot.shipment.orderReference || '—'}</div></div><div><strong>Sender</strong><div>{snapshot.sender.name}</div><div>{snapshot.sender.address}</div></div><div><strong>Receiver</strong><div>{snapshot.receiver.name}</div><div>{snapshot.receiver.address || '—'}</div><div>GLN {snapshot.receiver.gln || '—'}</div></div><div className="md:col-span-2"><strong>Packaging totals</strong><div>{snapshot.counts.pallets} pallets · {snapshot.counts.cartons} cartons · {snapshot.counts.boxes} boxes · {snapshot.counts.units} units</div></div></CardContent></Card>
    <Card><CardHeader><CardTitle>Scanner manifest QR</CardTitle></CardHeader><CardContent className="flex flex-wrap items-center gap-4"><QRCodeSVG value={manifestQr} size={192} level="M" marginSize={3} aria-label="RxTrace shipment manifest QR" /><p className="max-w-xl text-sm text-gray-600">Scan this QR in RxTrace Scanner to load the immutable pallet list. The QR identifies the shipment and does not dispatch or receive it.</p></CardContent></Card>
    <Card><CardHeader><CardTitle>SKU and batch summary</CardTitle></CardHeader><CardContent className="space-y-2">{snapshot.skuBatches.map((row, index) => <div key={`${row.skuId || row.skuCode}-${row.batch}-${index}`} className="grid gap-1 rounded border p-3 text-sm md:grid-cols-5"><span>{row.skuCode || 'SKU'} · {row.skuName || 'Product'}</span><span>GTIN {row.gtin || '—'}</span><span>Batch {row.batch || '—'}</span><span>Expiry {row.expiry || '—'}</span><span>{row.units} units</span></div>)}</CardContent></Card>
    <Card><CardHeader><CardTitle>Pallets</CardTitle></CardHeader><CardContent className="space-y-2">{snapshot.pallets.map((pallet) => <div key={pallet.id} className="flex flex-wrap items-center justify-between gap-3 rounded border p-3 text-sm"><div><div className="font-mono">{pallet.sscc}</div><div>Pallet {pallet.sequence} of {snapshot.counts.pallets} · {pallet.counts.cartons} cartons · {pallet.counts.boxes} boxes · {pallet.counts.units} units</div></div><Link className="rounded border px-3 py-2 text-xs" href={`/dashboard/search?code=${encodeURIComponent(pallet.sscc)}`}>View hierarchy</Link></div>)}</CardContent></Card>
  </main>;
}
