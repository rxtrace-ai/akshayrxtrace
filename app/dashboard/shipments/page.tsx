'use client';

import { useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Pallet = { id: string; sscc: string; complete: boolean; reasons?: string[]; counts: { cartons: number; boxes: number; units: number }; product?: { gtin?: string | null; batch?: string | null; expiry?: string | null } };
type Shipment = { id: string; shipment_number: string; destination_name: string; status: string; request_id: string; shipment_pallets?: Array<{ pallets?: { sscc?: string } }> };

export default function ShipmentsPage() {
  const [pallets, setPallets] = useState<Pallet[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [shipmentNumber, setShipmentNumber] = useState('');
  const [destination, setDestination] = useState('');
  const [destinationGln, setDestinationGln] = useState('');
  const [plants, setPlants] = useState<Array<{ id: string; name: string }>>([]);
  const [lines, setLines] = useState<Array<{ id: string; name: string }>>([]);
  const [plantId, setPlantId] = useState('');
  const [lineId, setLineId] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const [shipmentsResponse, palletsResponse] = await Promise.all([fetch('/api/shipments', { cache: 'no-store' }), fetch('/api/shipments/pallets', { cache: 'no-store' })]);
    const [shipmentsData, palletsData] = await Promise.all([shipmentsResponse.json(), palletsResponse.json()]);
    if (!shipmentsResponse.ok || !palletsResponse.ok) throw new Error('Could not load shipment or pallet records.');
    setShipments(shipmentsData.data.items || []);
    setPallets(palletsData.data.items || []);
  }
  useEffect(() => { refresh().catch((error) => setMessage(error.message)); }, []);
  useEffect(() => { void fetch('/api/print/plants').then((response) => response.json()).then((out) => setPlants(out.items || [])).catch(() => setPlants([])); }, []);
  useEffect(() => { setLineId(''); setLines([]); if (plantId) void fetch(`/api/user/plants/lines?plant_id=${encodeURIComponent(plantId)}`).then((response) => response.json()).then((out) => setLines(out.items || [])).catch(() => setLines([])); }, [plantId]);

  function togglePallet(id: string) { setSelected((old) => old.includes(id) ? old.filter((value) => value !== id) : [...old, id]); }
  async function createShipment(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const requestId = crypto.randomUUID();
      const response = await fetch('/api/shipments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ request_id: requestId, shipment_number: shipmentNumber, destination_name: destination, destination_gln: destinationGln || null, plant_id: plantId, production_line_id: lineId, pallet_ids: selected }) });
      const out = await response.json();
      if (!response.ok) throw new Error(out.errors?.[0] || 'Shipment creation failed.');
      setMessage(`Shipment ${out.data.shipment_number} created with ${out.data.counts.units} units.`);
      setShipmentNumber(''); setDestination(''); setDestinationGln(''); setSelected([]); await refresh();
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
    <div><h1 className="text-3xl font-semibold">Shipment Tracking</h1><p className="mt-1 text-sm text-gray-600">Create a shipment from complete, company-owned pallet hierarchies and record dispatch and receipt events.</p></div>
    {message && <Alert><AlertDescription>{message}</AlertDescription></Alert>}
    <Alert className="border-amber-200 bg-amber-50"><AlertDescription>TrustTags and regulatory endpoints remain disconnected pending provider API approval. Shipment history and EPCIS exports are generated from RxTrace records.</AlertDescription></Alert>
    <Card><CardHeader><CardTitle>Create shipment</CardTitle><CardDescription>Only unassigned pallets with unit → box → carton → pallet contents can be selected.</CardDescription></CardHeader><CardContent>
      <form onSubmit={(event) => void createShipment(event)} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3"><div><Label htmlFor="shipment-number">Shipment number</Label><Input id="shipment-number" required value={shipmentNumber} onChange={(event) => setShipmentNumber(event.target.value)} /></div><div><Label htmlFor="destination">Destination</Label><Input id="destination" required value={destination} onChange={(event) => setDestination(event.target.value)} /></div><div><Label htmlFor="destination-gln">Destination GLN (optional)</Label><Input id="destination-gln" value={destinationGln} onChange={(event) => setDestinationGln(event.target.value)} /></div><div><Label>Source plant</Label><Select value={plantId || 'none'} onValueChange={(value) => setPlantId(value === 'none' ? '' : value)}><SelectTrigger><SelectValue placeholder="Select plant" /></SelectTrigger><SelectContent><SelectItem value="none">Select plant</SelectItem>{plants.map((plant) => <SelectItem key={plant.id} value={plant.id}>{plant.name}</SelectItem>)}</SelectContent></Select></div><div><Label>Source production line</Label><Select value={lineId || 'none'} onValueChange={(value) => setLineId(value === 'none' ? '' : value)} disabled={!plantId}><SelectTrigger><SelectValue placeholder="Select line" /></SelectTrigger><SelectContent><SelectItem value="none">Select line</SelectItem>{lines.map((line) => <SelectItem key={line.id} value={line.id}>{line.name}</SelectItem>)}</SelectContent></Select></div></div>
        <div className="space-y-2"><Label>Pallets</Label>{pallets.length ? pallets.map((pallet) => <div key={pallet.id} className="rounded-md border p-3 text-sm"><div className="flex flex-wrap items-center gap-3"><label className={`flex flex-1 items-center gap-3 ${pallet.complete ? 'cursor-pointer' : 'opacity-60'}`}><input type="checkbox" disabled={!pallet.complete} checked={selected.includes(pallet.id)} onChange={() => togglePallet(pallet.id)} /><span className="font-mono">{pallet.sscc}</span><span>{pallet.counts.cartons} cartons - {pallet.counts.boxes} boxes - {pallet.counts.units} units</span></label><a className="rounded border px-2 py-1 text-xs" href={`/dashboard/search?code=${encodeURIComponent(pallet.sscc)}`}>View hierarchy</a></div>{pallet.product && <p className="mt-2 text-xs text-gray-600">GTIN {pallet.product.gtin || '-'} - Batch {pallet.product.batch || '-'} - Expiry {pallet.product.expiry || '-'}</p>}{!pallet.complete && <p className="mt-2 text-xs text-amber-700">{pallet.reasons?.join(' ') || 'Pallet hierarchy is incomplete.'}</p>}</div>) : <p className="text-sm text-gray-500">No unassigned pallets available.</p>}</div>
        <Button type="submit" disabled={busy || !plantId || !lineId || !selected.length}>{busy ? 'Working…' : 'Create shipment'}</Button>
      </form>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Shipment history</CardTitle></CardHeader><CardContent className="space-y-3">{shipments.map((shipment) => <div key={shipment.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"><div><div className="font-medium">{shipment.shipment_number} · {shipment.destination_name}</div><div className="text-xs text-gray-500">{shipment.status} · Request {shipment.request_id}</div><div className="mt-2 flex flex-wrap gap-2">{(shipment.shipment_pallets || []).map((link, index) => <a className="rounded border px-2 py-1 font-mono text-xs" key={`${shipment.id}-${index}`} href={`/dashboard/search?code=${encodeURIComponent(link.pallets?.sscc || '')}`}>Pallet {link.pallets?.sscc || 'unknown'} · View hierarchy</a>)}</div></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy || shipment.status !== 'draft'} onClick={() => void transition(shipment, 'dispatch')}>Record dispatch</Button><Button size="sm" variant="outline" disabled={busy || shipment.status !== 'dispatched'} onClick={() => void transition(shipment, 'receive')}>Confirm receipt</Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=json&shipment_id=${encodeURIComponent(shipment.id)}`} download>EPCIS 2.0 JSON</a></Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=xml&shipment_id=${encodeURIComponent(shipment.id)}`} download>EPCIS 1.2 XML</a></Button><Button size="sm" variant="outline" asChild><a href={`/api/epcis/export?format=csv&shipment_id=${encodeURIComponent(shipment.id)}`} download>Reconciliation CSV</a></Button></div></div>)}{!shipments.length && <p className="text-sm text-gray-500">No shipments recorded yet.</p>}</CardContent></Card>
  </main>;
}
