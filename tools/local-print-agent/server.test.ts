import { afterEach, describe, expect, it } from 'vitest';
import { createAgentServer } from './server.mjs';
import net from 'node:net';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const servers: Array<ReturnType<typeof createAgentServer>> = [];
const dataDirs: string[] = [];
async function openAgent(printers: unknown[]) {
  const dataDir = mkdtempSync(join(tmpdir(),'rxtrace-agent-test-')); dataDirs.push(dataDir);
  const server = createAgentServer({ allowedOrigins: new Set(['https://rxtrace.example']), printerDiscovery: async () => printers, dataDir });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Agent did not start');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const dir of dataDirs.splice(0)) rmSync(dir,{recursive:true,force:true});
});

describe('Local Print Agent endpoints', () => {
  it('reports agent health with the configured web origin', async () => {
    const base = await openAgent([]);
    const response = await fetch(`${base}/api/health`, { headers: { Origin: 'https://rxtrace.example' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://rxtrace.example');
    expect(await response.json()).toMatchObject({ status: 'online', running: true });
  });

  it('discovers printers with explicit type, formats, and connection identifier', async () => {
    const printer = { name: 'Label Queue', model: 'Zebra Driver', type: 'windows', status: 'Normal', connection_identifier: 'USB001', supported_formats: ['pdf', 'zpl'] };
    const base = await openAgent([printer]);
    const response = await fetch(`${base}/api/printers`, { headers: { Origin: 'https://rxtrace.example' } });
    expect((await response.json()).items).toEqual([printer]);
  });

  it('rejects origins outside RXTRACE_PRINT_AGENT_ORIGINS', async () => {
    const base = await openAgent([]);
    const response = await fetch(`${base}/api/health`, { headers: { Origin: 'https://unapproved.example' } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'Origin is not allowed by the local print agent' });
  });

  it('returns an empty discovery list when no printer is connected', async () => {
    const base = await openAgent([]);
    const response = await fetch(`${base}/api/printers`);
    expect((await response.json()).items).toEqual([]);
  });

  it('tests an Ethernet printer and sends a raw job only once for one request ID', async () => {
    let prints = 0;
    const printer = net.createServer((socket) => {
      let received = '';
      socket.on('data',(chunk)=>received += chunk.toString());
      socket.on('end',()=>{ if (received) prints += 1; });
    });
    await new Promise<void>((resolve)=>printer.listen(0,'127.0.0.1',resolve));
    try {
      const address = printer.address();
      if (!address || typeof address === 'string') throw new Error('Printer did not start');
      const base = await openAgent([]);
      const input = { request_id:'job-1', format:'zpl', content:'^XA^FO10,10^FDLabel^FS^XZ', printer:'Industrial', connection_type:'ethernet', ip_address:'127.0.0.1', port:address.port, confirmed:true };
      const test = await fetch(`${base}/api/test-connection`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
      expect((await test.json()).connected).toBe(true);
      const first = await fetch(`${base}/api/print`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
      expect(await first.json()).toMatchObject({sent:true,status:'queued'});
      const second = await fetch(`${base}/api/print`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
      expect(await second.json()).toMatchObject({sent:true,duplicate:true});
      const status = await fetch(`${base}/api/print-status?request_id=job-1`);
      expect(await status.json()).toMatchObject({request_id:'job-1',status:'queued'});
      expect(JSON.parse(readFileSync(join(dataDirs.at(-1)!,'jobs.json'),'utf8'))['job-1']).toMatchObject({status:'queued'});
      await new Promise((resolve)=>setTimeout(resolve,50));
      expect(prints).toBe(1);
    } finally { await new Promise<void>((resolve)=>printer.close(()=>resolve())); }
  });

  it('persists a confirmed manual printer in discovery', async () => {
    const base = await openAgent([]);
    const response = await fetch(`${base}/api/printers`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({printer_name:'Line Printer',model:'Industrial 100',connection_type:'ethernet',ip_address:'192.0.2.1',port:9100,supported_formats:['zpl'],confirmed:true,connection_tested:true})});
    expect(response.status).toBe(201);
    const discovery = await fetch(`${base}/api/printers`);
    expect((await discovery.json()).items).toContainEqual(expect.objectContaining({name:'Line Printer',model:'Industrial 100',type:'ethernet',supported_formats:['zpl']}));
    const disabled=await fetch(`${base}/api/printers?name=Line%20Printer`,{method:'DELETE'});
    expect(disabled.status).toBe(200);
    expect((await (await fetch(`${base}/api/printers`)).json()).items).toEqual([]);
  });
});
