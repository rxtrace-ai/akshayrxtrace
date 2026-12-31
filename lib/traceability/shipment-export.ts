'use client';

import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import type { ShipmentContentSnapshot } from '@/lib/traceability/shipment-documents';

export async function renderShipmentManifestPdf(snapshot: ShipmentContentSnapshot, authorizedShipmentUrl: string) {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 42;
  const contentWidth = pageWidth - margin * 2;
  const qr = await QRCode.toDataURL(authorizedShipmentUrl, { width: 220, margin: 1, errorCorrectionLevel: 'M' });
  let y = 48;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text('Shipment Manifest', margin, y);
  doc.addImage(qr, 'PNG', pageWidth - margin - 76, 38, 76, 76);
  y += 28; doc.setFontSize(13); doc.text(snapshot.shipment.number, margin, y);
  y += 22; doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  const text = (value: string, x = margin, width = contentWidth) => {
    const lines = doc.splitTextToSize(value || '—', width);
    doc.text(lines, x, y); y += Math.max(1, lines.length) * 12;
  };
  text(`Shipment date: ${snapshot.shipment.date}    Status: ${snapshot.shipment.status || 'draft'}`);
  text(`Invoice: ${snapshot.shipment.invoiceReference || '—'}    Order: ${snapshot.shipment.orderReference || '—'}`);
  y += 8;
  doc.setFont('helvetica', 'bold'); doc.text('Sender', margin, y); doc.text('Receiver', margin + contentWidth / 2, y); y += 12;
  doc.setFont('helvetica', 'normal');
  const sender = doc.splitTextToSize(`${snapshot.sender.name}\n${snapshot.sender.address}`, contentWidth / 2 - 12);
  const receiver = doc.splitTextToSize(`${snapshot.receiver.name}\n${snapshot.receiver.address || '—'}\nGLN: ${snapshot.receiver.gln || '—'}`, contentWidth / 2 - 12);
  doc.text(sender, margin, y); doc.text(receiver, margin + contentWidth / 2, y); y += Math.max(sender.length, receiver.length) * 12 + 14;
  doc.setFont('helvetica', 'bold'); doc.text('Packaging totals', margin, y); y += 14;
  doc.setFont('helvetica', 'normal');
  text(`Pallets: ${snapshot.counts.pallets}    Cartons: ${snapshot.counts.cartons}    Boxes: ${snapshot.counts.boxes}    Units: ${snapshot.counts.units}`);
  y += 8; doc.setFont('helvetica', 'bold'); doc.text('SKU and batch summary', margin, y); y += 15;
  doc.setFontSize(8); doc.text('SKU / Product', margin, y); doc.text('GTIN', margin + 165, y); doc.text('Batch / Expiry', margin + 280, y); doc.text('Units', pageWidth - margin - 34, y, { align: 'right' }); y += 7;
  doc.setDrawColor(140); doc.line(margin, y, pageWidth - margin, y); y += 13; doc.setFont('helvetica', 'normal');
  for (const row of snapshot.skuBatches) {
    if (y > 700) { doc.addPage(); y = 48; }
    const sku = doc.splitTextToSize(`${row.skuCode || '—'} ${row.skuName ? `· ${row.skuName}` : ''}`, 156);
    doc.text(sku, margin, y); doc.text(row.gtin || '—', margin + 165, y); doc.text(`${row.batch || '—'} / ${row.expiry || '—'}`, margin + 280, y); doc.text(String(row.units), pageWidth - margin - 34, y, { align: 'right' });
    y += Math.max(sku.length, 1) * 12 + 4;
  }
  y += 8; doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text('Pallet SSCCs', margin, y); y += 14; doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  for (const pallet of snapshot.pallets) {
    if (y > 720) { doc.addPage(); y = 48; }
    doc.text(`${pallet.sequence} of ${snapshot.counts.pallets}    ${pallet.sscc}`, margin, y); y += 13;
  }
  return doc.output('blob');
}

export function shipmentFileStem(shipmentNumber: string) {
  return `rxtrace-shipment-${shipmentNumber.replace(/[^a-z0-9-]/gi, '-')}`;
}
