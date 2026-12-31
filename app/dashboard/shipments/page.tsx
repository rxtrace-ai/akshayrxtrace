'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useOperationalContext } from '@/components/layout/OperationalContextProvider';

type Pallet = { id: string; sscc: string; complete: boolean; reasons?: string[]; counts: { cartons: number; boxes: number; units: number }; product?: { gtin?: string | null; batch?: string | null; expiry?: string | null } };
type Shipment = { id: string; shipment_number: string; destination_name: string; status: string; shipment_pallets?: Array<{ pallets?: { sscc?: string } }> };

export default function ShipmentsPage() {
  const [pallets, setPallets] = useState<Pallet[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
  const [destinationAddress, setDestinationAddress] = useState('');
  const [destinationGln, setDestinationGln] = useState('');
  const [invoiceReference, setInvoiceReference] = useState('');
  const [orderReference, setOrderReference] = useState('');
  const [countryCode, setCountryCode] = useState('');
  const [profileKey, setProfileKey] = useState('');
  const [shipmentDate, setShipmentDate] = useState(new Date().toISOString().slice(0, 10));
  const { plantId, lineId, data: operationalContext } = useOperationalContext();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const params = new URLSearchParams();
    if (plantId) params.set('plant_id', plantId);
    if (lineId) params.set('production_line_id', lineId);
    const query = params.size ? `?${params.toString()}` : '';
    const [shipmentsResponse, palletsResponse] = await Promise.all([
      fetch(`/api/shipments${query}`, { cache: 'no-store' }),
      fetch(`/api/shipments/pallets${query}`, { cache: 'no-store' }),
    ]);
    const [shipmentsData, palletsData] = await Promise.all([shipmentsResponse.json(), palletsResponse.json()]);
    if (!shipmentsResponse.ok || !palletsResponse.ok) throw new Error('Could not load shipment or pallet records.');
    setShipments(shipmentsData.data.items || []);
    setPallets(palletsData.data.items || []);
  }, [plantId, lineId]);

  useEffect(() => { refresh().catch((error) => setMessage(error.message)); }, [refresh]);
  useEffect(() => { setSelected([]); }, [plantId, lineId]);

  function togglePallet(id: string) { setSelected((old) => old.includes(id) ? old.filter((value) => value !== id) : [...old, id]); }

  async function createShipment(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const requestId = crypto.randomUUID();
      const response = await fetch('/api/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
        body: JSON.stringify({ request_id: requestId, destination_name: destination, destination_address: destinationAddress, destination_gln: destinationGln || null, invoice_reference: invoiceReference, order_reference: orderReference, shipment_date: shipmentDate, country_code: countryCode || null, profile_key: profileKey || null, plant_id: plantId, production_line_id: lineId, pallet_ids: selected }),
      });
      const out = await response.json();
      if (!response.ok) throw new Error(out.errors?.[0] || 'Shipment creation failed.');
      setMessage(`Shipment ${out.data.shipment_number} created with ${out.data.counts.units} units.`);
      setDestination(''); setDestinationAddress(''); setDestinationGln(''); setInvoiceReference(''); setOrderReference(''); setCountryCode(''); setProfileKey(''); setSelected([]); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Shipment creation failed.'); }
    finally { setBusy(false); }
  }

  async function transition(shipment: Shipment, action: 'dispatch' | 'receive') {
    setBusy(true); setMessage('');
    try {
      const requestId = crypto.randomUUID();
      const response = await fetch(`/api/shipments/${shipment.id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId }) });
      const out = await response.json();
      if (!response.ok) throw new Error(out.errors?.[0] || `Shipment ${action} failed.`);
      setMessage(`Shipment ${shipment.shipment_number}: ${out.status}.`); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : `Shipment ${action} failed.`); }
    finally { setBusy(false); }
  }

  return <main className="mx-auto max-w-6xl space-y-6">
    <div><h1 className="text-3xl font-semibold">Shipment Tracking</h1><p className="mt-1 text-sm text-gray-600">Create a shipment from complete, company owned pallet hierarchies and record dispatch and receipt events.</p></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Alert className="border-amber-200 bg-amber-50"><AlertDescription>TrustTags and regulatory endpoints remain disconnected pending provider API approval. Shipment history and EPCIS exports are generated from RxTrace records.</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Create shipment</CardTitle><CardDescription>A company scoped shipment number is assigned when the shipment and its pallets are committed.</CardDescription></CardHeader><CardContent>
      <form onSubmit={(event) => void createShipment(event)} className="space-y-4">
        <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">Origin: {operationalContext?.plants?.find((plant) => plant.id === plantId)?.name || 'Select a plant'} / {operationalContext?.lines?.find((plantLine) => plantLine.id === lineId)?.name || 'Select a production line'}; sender defaults to company and plant address.</p>
        <div className="grid gap-4 md:grid-cols-3">
          <div><Label htmlFor="shipment-date">Shipment date</Label><Input id="shipment-date" type="date" required value={shipmentDate} onChange={(event) => setShipmentDate(event.target.value)} /></div>
          <div><Label htmlFor="destination">Receiver</Label><Input id="destination" required maxLength={200} value={destination} onChange={(event) => setDestination(event.target.value)} /></div>
          <div><Label htmlFor="destination-gln">Destination GLN (optional)</Label><Input id="destination-gln" value={destinationGln} onChange={(event) => setDestinationGln(event.target.value)} /></div>
          <div className="md:col-span-3"><Label htmlFor="destination-address">Destination address</Label><Input id="destination-address" required maxLength={500} value={destinationAddress} onChange={(event) => setDestinationAddress(event.target.value)} /></div>
          <div><Label htmlFor="invoice-reference">Invoice reference</Label><Input id="invoice-reference" maxLength={120} value={invoiceReference} onChange={(event) => setInvoiceReference(event.target.value)} /></div>
          <div><Label htmlFor="order-reference">Order reference</Label><Input id="order-reference" maxLength={120} value={orderReference} onChange={(event) => setOrderReference(event.target.value)} /></div>
          <div><Label htmlFor="shipment-country">Market country code</Label><Input id="shipment-country" placeholder="KE" maxLength={2} value={countryCode} onChange={(event) => setCountryCode(event.target.value.toUpperCase())} /></div>
          <div><Label htmlFor="shipment-profile">Compliance profile key</Label><Input id="shipment-profile" maxLength={120} value={profileKey} onChange={(event) => setProfileKey(event.target.value)} /></div>
        </div>
        <div className="space-y-2"><Label>Pallets</Label>{pallets.length ? pallets.map((pallet) => <div key={pallet.id} className="rounded-md border p-3 text-sm"><div className="flex flex-wrap items-center gap-3"><label className={`flex flex-1 items-center gap-3 ${pallet.complete ? 'cursor-pointer' : 'opacity-60'}`}><input type="checkbox" disabled={!pallet.complete} checked={selected.includes(pallet.id)} onChange={() => togglePallet(pallet.id)} /><span className="font-mono">{pallet.sscc}</span><span>{pallet.counts.cartons} cartons · {pallet.counts.boxes} boxes · {pallet.counts.units} units</span></label><a className="rounded border px-2 py-1 text-xs" href={`/dashboard/search?code=${encodeURIComponent(pallet.sscc)}`}>View hierarchy</a></div>{pallet.product && <p className="mt-2 text-xs text-gray-600">GTIN {pallet.product.gtin || '—'} · Batch {pallet.product.batch || '—'} · Expiry {pallet.product.expiry || '—'}</p>}{!pallet.complete && <p className="mt-2 text-xs text-amber-700">{pallet.reasons?.join(' ') || 'Pallet hierarchy is incomplete.'}</p>}</div>) : <p className="text-sm text-gray-500">No unassigned pallets available.</p>}</div>
        <Button type="submit" disabled={busy || !plantId || !lineId || !selected.length}>{busy ? 'Working…' : 'Create shipment'}</Button>
      </form>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Shipment history</CardTitle></CardHeader><CardContent className="space-y-3">{shipments.map((shipment) => <div key={shipment.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"><div><div className="font-medium">{shipment.shipment_number} · {shipment.destination_name}</div><div className="text-xs text-gray-500">{shipment.status}</div><div className="mt-2 flex flex-wrap gap-2">{(shipment.shipment_pallets || []).map((link, index) => <a className="rounded border px-2 py-1 font-mono text-xs" key={`${shipment.id}-${index}`} href={`/dashboard/search?code=${encodeURIComponent(link.pallets?.sscc || '')}`}>Pallet {link.pallets?.sscc || 'unknown'} · View hierarchy</a>)}</div></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy || shipment.status !== 'draft'} onClick={() => void transition(shipment, 'dispatch')}>Record dispatch</Button><Button size="sm" variant="outline" disabled={busy || shipment.status !== 'dispatched'} onClick={() => void transition(shipment, 'receive')}>Confirm receipt</Button><Button size="sm" variant="outline" asChild><a href={`/dashboard/operations/print-center?shipment_id=${encodeURIComponent(shipment.id)}`}>Manifest & labels</a></Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=json&shipment_id=${encodeURIComponent(shipment.id)}`} download>EPCIS 2.0 JSON</a></Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=xml&shipment_id=${encodeURIComponent(shipment.id)}`} download>EPCIS 1.2 XML</a></Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=csv&shipment_id=${encodeURIComponent(shipment.id)}`} download>Reconciliation CSV</a></Button></div></div>)}{!shipments.length && <p className="text-sm text-gray-500">No shipments recorded yet.</p>}</CardContent></Card>
  </main>;
}
