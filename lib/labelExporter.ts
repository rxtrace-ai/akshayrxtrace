import { saveAs } from 'file-saver';
import { jsPDF } from 'jspdf';

export type CodeType = 'DATAMATRIX' | 'GS1_128' | 'QR';
export type ExportFormat = 'PDF' | 'PNG' | 'JPG' | 'ZPL' | 'EPL' | 'ZIP' | 'PRINT';
export interface LabelData {
  id: string;
  payload: string;
  codeType: CodeType;
  displayText?: string;
  metadata?: Record<string, unknown>;
}

async function codeImage(label: LabelData, width: number, height: number) {
  const bwipjs = (await import('bwip-js')).default;
  const canvas = document.createElement('canvas');
  await bwipjs.toCanvas(canvas, {
    bcid: label.codeType === 'GS1_128' ? 'gs1-128' : label.codeType === 'QR' ? 'qrcode' : 'datamatrix',
    text: label.payload, scale: 3, width, height, includetext: false, parsefnc: true,
  });
  return canvas;
}

function safeText(value: string) { return value.replace(/[\^~\r\n]/g, ' ').slice(0, 240); }
function gs1SsccData(payload: string) { const sscc = payload.replace(/^\(00\)/, '').replace(/^00(?=\d{18}$)/, ''); if (!/^\d{18}$/.test(sscc)) throw new Error('Invalid SSCC AI (00) payload'); return `>;>800${sscc}`; }

export async function exportToPDF(labels: LabelData[], filename = 'labels.pdf', options: { openPrintDialog?: boolean; labelsPerPage?: number; pageSize?: 'a4' | 'letter' } = {}) {
  if (!labels.length) throw new Error('No labels to export');
  const { openPrintDialog = false, labelsPerPage = 6, pageSize = 'a4' } = options;
  const doc = new jsPDF({ unit: 'pt', format: pageSize });
  const pageWidth = doc.internal.pageSize.getWidth(), pageHeight = doc.internal.pageSize.getHeight();
  const cols = 2, rows = Math.ceil(labelsPerPage / cols), w = pageWidth / cols, h = pageHeight / rows;
  for (let i = 0; i < labels.length; i++) {
    if (i && i % labelsPerPage === 0) doc.addPage();
    const x = (i % cols) * w + 16, y = (Math.floor(i % labelsPerPage / cols)) * h + 16;
    const isLinear = labels[i].codeType === 'GS1_128';
    const cw = w - 32, ch = isLinear ? Math.min(100, h * 0.38) : Math.min(145, h * 0.42);
    const canvas = await codeImage(labels[i], cw, ch);
    doc.addImage(canvas.toDataURL('image/png'), 'PNG', x, y, cw, ch);
    doc.setFontSize(9); doc.setTextColor(20);
    const lines = doc.splitTextToSize(labels[i].displayText || labels[i].payload, cw);
    doc.text(lines, x, y + ch + 17, { maxWidth: cw });
  }
  const blob = doc.output('blob');
  if (openPrintDialog) {
    const url = URL.createObjectURL(blob), win = window.open(url, '_blank');
    if (win) win.onload = () => { win.print(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    else saveAs(blob, filename);
  } else saveAs(blob, filename);
}

export async function exportToPNG(labels: LabelData[], filename = 'label.png', jpeg = false) {
  if (!labels.length) throw new Error('No labels to export');
  const cols = labels.length > 1 ? 2 : 1, rows = Math.ceil(labels.length / cols), width = 900, height = Math.max(500, rows * 500);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas rendering is unavailable');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.fillStyle = '#111';
  for (let i = 0; i < labels.length; i++) {
    const col = i % cols, row = Math.floor(i / cols), x = col * (width / cols) + 24, y = row * 500 + 22, cw = width / cols - 48;
    const image = await codeImage(labels[i], cw, labels[i].codeType === 'GS1_128' ? 100 : 220);
    ctx.drawImage(image, x, y, cw, labels[i].codeType === 'GS1_128' ? 100 : 220);
    ctx.font = '20px Arial';
    const lines = (labels[i].displayText || labels[i].payload).split('\n');
    lines.forEach((line, lineNo) => ctx.fillText(line.slice(0, 100), x, y + (labels[i].codeType === 'GS1_128' ? 135 : 255) + lineNo * 27, cw));
  }
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Could not encode label image')), jpeg ? 'image/jpeg' : 'image/png', 0.95));
  saveAs(blob, filename);
}

export async function renderLabelsAsBlob(labels: LabelData[], format: 'PDF' | 'PNG' | 'JPG') {
  if (!labels.length) throw new Error('No labels to render');
  if (format === 'PDF') {
    const doc = new jsPDF({ unit:'pt', format:'a4' }), pageWidth = doc.internal.pageSize.getWidth(), pageHeight = doc.internal.pageSize.getHeight();
    const cols=2, rows=3, w=pageWidth/cols, h=pageHeight/rows;
    for (let i=0;i<labels.length;i++) { if (i && i%6===0) doc.addPage(); const x=(i%cols)*w+16, y=Math.floor(i%6/cols)*h+16, cw=w-32, ch=labels[i].codeType==='GS1_128'?100:145; const image=await codeImage(labels[i],cw,ch); doc.addImage(image.toDataURL('image/png'),'PNG',x,y,cw,ch); doc.setFontSize(9); doc.text(doc.splitTextToSize(labels[i].displayText || labels[i].payload,cw),x,y+ch+17,{maxWidth:cw}); }
    return doc.output('blob');
  }
  const cols=labels.length>1?2:1, rows=Math.ceil(labels.length/cols), canvas=document.createElement('canvas'); canvas.width=900; canvas.height=Math.max(500,rows*500); const ctx=canvas.getContext('2d'); if(!ctx) throw new Error('Canvas rendering is unavailable'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.fillStyle='#111';
  for(let i=0;i<labels.length;i++){const x=(i%cols)*(900/cols)+24,y=Math.floor(i/cols)*500+22,cw=900/cols-48,image=await codeImage(labels[i],cw,labels[i].codeType==='GS1_128'?100:220);ctx.drawImage(image,x,y,cw,labels[i].codeType==='GS1_128'?100:220);ctx.font='20px Arial';(labels[i].displayText||labels[i].payload).split('\n').forEach((line,n)=>ctx.fillText(line.slice(0,100),x,y+(labels[i].codeType==='GS1_128'?135:255)+n*27,cw));}
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob((blob)=>blob?resolve(blob):reject(new Error('Could not encode label image')),format==='JPG'?'image/jpeg':'image/png',0.95));
}

export async function exportToZPL(labels: LabelData[], filename = 'labels.zpl') {
  if (!labels.length) throw new Error('No labels to export');
  const content = labels.map((label) => `^XA\n^CI28\n^FO40,35^A0N,25,25^FD${safeText(label.displayText || '')}^FS\n${label.codeType === 'GS1_128' ? `^FO40,100^BCN,100,Y,N,N^FD${gs1SsccData(label.payload)}^FS` : `^FO40,100^BXN,7,200^FD${label.payload}^FS`}\n^XZ`).join('\n');
  saveAs(new Blob([content], { type: 'text/plain;charset=utf-8' }), filename);
}

export async function exportToEPL(labels: LabelData[], filename = 'labels.epl') {
  if (!labels.length) throw new Error('No labels to export');
  const content = labels.map((label) => `N\nA30,25,0,3,1,1,N,"${safeText(label.displayText || '')}"\n${label.codeType === 'GS1_128' ? `B30,90,0,1,2,4,90,B,"${gs1SsccData(label.payload)}"` : `b30,90,D,7,200,0,0,${safeText(label.payload)}`}\nP1`).join('\n');
  saveAs(new Blob([content], { type: 'text/plain;charset=utf-8' }), filename);
}

export function renderRawLabels(labels: LabelData[], format: 'ZPL' | 'EPL' | 'TXT' | 'CSV') {
  if (!labels.length) throw new Error('No labels to render');
  if (format === 'ZPL') return labels.map((label) => `^XA\n^CI28\n^FO40,35^A0N,25,25^FD${safeText(label.displayText || '')}^FS\n${label.codeType === 'GS1_128' ? `^FO40,100^BCN,100,Y,N,N^FD${gs1SsccData(label.payload)}^FS` : `^FO40,100^BXN,7,200^FD${label.payload}^FS`}\n^XZ`).join('\n');
  if (format === 'EPL') return labels.map((label) => `N\nA30,25,0,3,1,1,N,"${safeText(label.displayText || '')}"\n${label.codeType === 'GS1_128' ? `B30,90,0,1,2,4,90,B,"${gs1SsccData(label.payload)}"` : `b30,90,D,7,200,0,0,${safeText(label.payload)}`}\nP1`).join('\n');
  const rows = [['level','product','gtin','batch','mfd','expiry','mrp','package_quantity','serial_or_sscc','payload'], ...labels.map((label) => [String(label.metadata?.packagingLevel || ''), String(label.metadata?.product || ''), String(label.metadata?.gtin || ''), String(label.metadata?.batch || ''), String(label.metadata?.mfd || ''), String(label.metadata?.expiry || ''), String(label.metadata?.mrp ?? ''), String(label.metadata?.packageQuantity || ''), String(label.metadata?.serial || ''), label.payload])];
  return format === 'CSV' ? rows.map((row) => row.map((value) => `"${value.replaceAll('"','""')}"`).join(',')).join('\r\n') : rows.map((row) => row.join('\t')).join('\r\n');
}

export async function exportToZIP(labels: LabelData[], filename = 'labels.zip') {
  const { default: JSZip } = await import('jszip');
  if (!labels.length) throw new Error('No labels to export');
  const zip = new JSZip();
  for (const label of labels) {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    if (!ctx) continue;
    const image = await codeImage(label, 500, label.codeType === 'GS1_128' ? 120 : 350); canvas.width = 600; canvas.height = 500; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 600, 500); ctx.drawImage(image, 30, 20, 540, label.codeType === 'GS1_128' ? 120 : 350); ctx.fillStyle = '#111'; ctx.font = '18px Arial'; ctx.fillText(label.displayText || '', 30, 410, 540);
    zip.file(`label_${label.id}.png`, await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png')));
  }
  saveAs(await zip.generateAsync({ type: 'blob' }), filename);
}

export async function exportLabels(labels: LabelData[], format: ExportFormat, filename?: string) {
  if (format === 'PDF' || format === 'PRINT') return exportToPDF(labels, filename || 'labels.pdf', { openPrintDialog: format === 'PRINT' });
  if (format === 'PNG') return exportToPNG(labels, filename || 'labels.png');
  if (format === 'JPG') return exportToPNG(labels, filename || 'labels.jpg', true);
  if (format === 'ZPL') return exportToZPL(labels, filename || 'labels.zpl');
  if (format === 'EPL') return exportToEPL(labels, filename || 'labels.epl');
  if (format === 'ZIP') return exportToZIP(labels, filename || 'labels.zip');
  throw new Error(`Unsupported export format: ${format}`);
}
