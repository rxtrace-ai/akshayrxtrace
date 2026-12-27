import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = Number(process.env.RXTRACE_PRINT_AGENT_PORT || 17832);
export function parseAllowedOrigins(value = process.env.RXTRACE_PRINT_AGENT_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000') {
  return new Set(value.split(',').map((origin) => origin.trim()).filter(Boolean));
}
const allowed = new Set(['pdf','png','jpg','zpl','epl','txt','csv']);
const send = (res, code, value, origin = res.rxOrigin) => { res.writeHead(code, { 'Content-Type': 'application/json', ...(origin ? { 'Access-Control-Allow-Origin':origin, 'Vary':'Origin' } : {}), 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); res.end(JSON.stringify(value)); };
const body = (req) => new Promise((resolve, reject) => { let raw = ''; req.on('data', (chunk) => { raw += chunk; if (raw.length > 50_000_000) reject(new Error('Request too large')); }); req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { reject(new Error('Invalid JSON')); } }); });
export function discoverPrinters() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const script = 'Get-Printer | Select-Object Name,DriverName,PrinterStatus,PortName | ConvertTo-Json -Compress';
    const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], { windowsHide: true });
    let out = ''; child.stdout.on('data', (chunk) => out += chunk); child.on('close', () => { try { const parsed = JSON.parse(out || '[]'); const rows = Array.isArray(parsed) ? parsed : [parsed]; resolve(rows.map((p) => ({ name:p.Name, model:p.DriverName, type:'windows', status:String(p.PrinterStatus || 'unknown'), connection_identifier:p.PortName, identifier:p.PortName, supported_formats:['pdf','png','jpg','txt','csv'], formats:['pdf','png','jpg','txt','csv'] }))); } catch { resolve([]); } });
    child.on('error', () => resolve([]));
  });
}
function testTcp(host, port, timeout = 2500) {
  return new Promise((resolve) => { const socket = net.createConnection({ host, port }); const finish = (ok) => { socket.destroy(); resolve(ok); }; socket.setTimeout(timeout); socket.once('connect', () => finish(true)); socket.once('error', () => finish(false)); socket.once('timeout', () => finish(false)); });
}
export function createAgentServer({ allowedOrigins = parseAllowedOrigins(), printerDiscovery = discoverPrinters, dataDir = process.env.RXTRACE_PRINT_AGENT_DATA_DIR || join(homedir(), '.rxtrace-print-agent') } = {}) {
const jobsPath = join(dataDir, 'jobs.json');
const profilesPath = join(dataDir, 'printers.json');
let savedJobs = {};
try { savedJobs = JSON.parse(readFileSync(jobsPath, 'utf8')); } catch { /* New agent installation. */ }
const jobs = new Map(Object.entries(savedJobs));
let savedProfiles = {};
try { savedProfiles = JSON.parse(readFileSync(profilesPath, 'utf8')); } catch { /* No configured printers yet. */ }
const profiles = new Map(Object.entries(savedProfiles));
const inFlight = new Set();
const recordJob = (id, status, printer) => {
  if (!id) return;
  jobs.set(id, { request_id:id, status, printer, updated_at:new Date().toISOString() });
  mkdirSync(dirname(jobsPath), { recursive:true });
  const temporaryPath = `${jobsPath}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(Object.fromEntries(jobs)));
  renameSync(temporaryPath, jobsPath);
};
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  res.rxOrigin = origin;
  if (origin && !allowedOrigins.has(origin)) return send(res, 403, { error:'Origin is not allowed by the local print agent' });
  if (req.method === 'OPTIONS') { if (!origin) { res.writeHead(204); return res.end(); } res.writeHead(204, { 'Access-Control-Allow-Origin':origin, 'Vary':'Origin', 'Access-Control-Allow-Methods':'GET,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers':'Content-Type' }); return res.end(); }
  const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  if (req.method === 'GET' && (path === '/health' || path === '/api/health')) return send(res, 200, { status:'online', running:true, version:'1.0.0' }, origin);
  if (req.method === 'GET' && (path === '/printers' || path === '/api/printers')) return send(res, 200, { items: [...await printerDiscovery(), ...profiles.values()] }, origin);
  if (req.method === 'DELETE' && path === '/api/printers') {
    const name=new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('name');
    if (!name || !profiles.has(name)) return send(res,404,{error:'Configured printer not found'},origin);
    profiles.delete(name);
    writeFileSync(`${profilesPath}.tmp`,JSON.stringify(Object.fromEntries(profiles)));
    renameSync(`${profilesPath}.tmp`,profilesPath);
    return send(res,200,{ok:true},origin);
  }
  if (req.method === 'GET' && path === '/api/print-status') {
    const requestId = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('request_id');
    return requestId && jobs.has(requestId) ? send(res, 200, jobs.get(requestId), origin) : send(res, 404, { status:'unknown', message:'Print request not found' }, origin);
  }
  if (req.method !== 'POST') return send(res, 404, { error:'Not found' }, origin);
  try {
    const input = await body(req);
    if (path === '/api/printers') {
      if (!input.confirmed || !input.connection_tested || !input.printer_name || !['ethernet','usb','rs232','windows'].includes(input.connection_type)) return send(res,400,{error:'Test and confirm the printer before saving'});
      const profile = {name:String(input.printer_name),model:String(input.model || ''),type:String(input.connection_type),status:'configured',connection_identifier:String(input.local_identifier || (input.ip_address ? `${input.ip_address}:${input.port}` : '')),supported_formats:Array.isArray(input.supported_formats) ? input.supported_formats : [],ip_address:input.ip_address || null,port:input.port || null,baud_rate:input.baud_rate || null,local_identifier:input.local_identifier || null};
      profiles.set(profile.name,profile);
      mkdirSync(dirname(profilesPath),{recursive:true});
      writeFileSync(`${profilesPath}.tmp`,JSON.stringify(Object.fromEntries(profiles)));
      renameSync(`${profilesPath}.tmp`,profilesPath);
      return send(res,201,{item:profile});
    }
    if (path === '/test-connection' || path === '/api/test-connection') {
      if (input.connection_type === 'ethernet') return send(res, 200, { connected:await testTcp(String(input.ip_address || ''), Number(input.port)), status:'tested' });
      if (input.connection_type === 'windows') { const list = await printerDiscovery(); return send(res, 200, { connected:list.some((p) => p.name === input.printer_name), status:'tested' }); }
      if (input.connection_type === 'usb' || input.connection_type === 'rs232') {
        const identifier = String(input.local_identifier || '');
        if (!identifier || process.platform !== 'win32') return send(res, 200, { connected:false, status:'manual_confirmation_required', message:'Provide a Windows device identifier (printer queue or COM port) to test this connection.' });
        const script = input.connection_type === 'rs232' ? `Get-CimInstance Win32_SerialPort | Where-Object DeviceID -eq '${identifier.replaceAll("'","''")}' | Measure-Object | Select-Object -ExpandProperty Count` : `Get-Printer | Where-Object Name -eq '${identifier.replaceAll("'","''")}' | Measure-Object | Select-Object -ExpandProperty Count`;
        const child = spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true}); let out=''; child.stdout.on('data',(chunk)=>out+=chunk); child.on('close',()=>send(res,200,{connected:Number(out.trim())>0,status:'tested'})); child.on('error',()=>send(res,500,{connected:false,status:'failed'})); return;
      }
      return send(res, 400, { error:'Unsupported connection type' });
    }
    if (path === '/print' || path === '/api/print') {
      const requestId = String(input.request_id || '').trim();
      if (!requestId || requestId.length > 120) return send(res, 400, { error:'A valid request ID is required' });
      if (requestId && jobs.get(requestId)?.status === 'queued') return send(res, 200, { sent:true, status:'queued', duplicate:true, printer:jobs.get(requestId).printer });
      if (inFlight.has(requestId)) return send(res, 202, { sent:false, status:'pending', duplicate:true });
      if (!allowed.has(String(input.format).toLowerCase())) return send(res, 400, { error:'Unsupported format' });
      if (!input.confirmed || !input.printer) return send(res, 400, { error:'Select and confirm a printer before sending output' });
      inFlight.add(requestId);
      res.once('finish', () => inFlight.delete(requestId));
      if (input.connection_type === 'ethernet') {
        if (!['zpl','epl','txt','csv'].includes(String(input.format).toLowerCase())) return send(res, 400, { error:'Network industrial printers require a supported raw printer format' });
        const connected = await testTcp(input.ip_address, Number(input.port)); if (!connected) return send(res, 503, { error:'Printer connection failed' });
        await new Promise((resolve, reject) => { const socket = net.createConnection({ host:input.ip_address, port:Number(input.port) }); socket.once('connect', () => socket.end(String(input.content || ''), resolve)); socket.once('error', reject); });
        recordJob(requestId, 'queued', input.printer); return send(res, 200, { sent:true, status:'queued', printer:input.printer });
      }
      if (input.connection_type === 'windows' || input.connection_type === 'usb') {
        const queueName = input.local_identifier || input.printer;
        const list = await printerDiscovery(); if (!list.some((p) => p.name === queueName)) return send(res, 404, { error:'Windows printer queue is not installed' });
        if (['pdf','png','jpg'].includes(String(input.format).toLowerCase())) {
          const folder = await mkdtemp(join(tmpdir(),'rxtrace-print-'));
          const file = join(folder, `label.${String(input.format).toLowerCase()}`);
          try {
            await writeFile(file, Buffer.from(String(input.content_base64 || ''),'base64'));
            const script = "Start-Process -FilePath $args[0] -Verb PrintTo -ArgumentList ('\"' + $args[1] + '\"') -Wait";
            const child = spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script,file,String(queueName)],{windowsHide:true,stdio:['ignore','ignore','pipe']});
            let errorText=''; child.stderr.on('data',(chunk)=>errorText+=chunk); const code = await new Promise((resolve)=>child.on('close',resolve));
            if (code !== 0) return send(res,500,{error:errorText || 'Windows print queue rejected the job'});
            recordJob(requestId, 'queued', queueName); return send(res,200,{sent:true,status:'queued',printer:queueName});
          } finally { await rm(folder,{recursive:true,force:true}); }
        }
        if (!['txt','csv'].includes(String(input.format).toLowerCase())) return send(res, 400, { error:'Selected Windows queue does not support this format' });
        const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',`$input | Out-Printer -Name '${String(queueName).replaceAll("'","''")}'`], { windowsHide:true, stdio:['pipe','ignore','pipe'] }); child.stdin.end(String(input.content || '')); child.on('close', (code) => { if (code === 0) { recordJob(requestId, 'queued', queueName); send(res, 200, { sent:true, status:'queued', printer:queueName }); } else send(res, 500, { error:'Windows print queue rejected the job' }); }); return;
      }
      if (input.connection_type === 'rs232') {
        if (!['zpl','epl','txt','csv'].includes(String(input.format).toLowerCase()) || !/^COM\d+$/i.test(String(input.local_identifier || '')) || !Number(input.baud_rate)) return send(res,400,{error:'RS-232 jobs require a COM port, baud rate, and text printer format'});
        const script = "$port = New-Object System.IO.Ports.SerialPort($args[0],[int]$args[1],[System.IO.Ports.Parity]::None,8,[System.IO.Ports.StopBits]::One); try { $port.Open(); $bytes = [System.Text.Encoding]::UTF8.GetBytes($args[2]); $port.Write($bytes,0,$bytes.Length) } finally { if ($port.IsOpen) { $port.Close() } }";
        const child = spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script,String(input.local_identifier),String(input.baud_rate),String(input.content || '')],{windowsHide:true,stdio:['ignore','ignore','pipe']}); let errorText=''; child.stderr.on('data',(chunk)=>errorText+=chunk); const code=await new Promise((resolve)=>child.on('close',resolve)); if (code === 0) { recordJob(requestId, 'queued', input.printer); return send(res,200,{sent:true,status:'queued',printer:input.printer}); } return send(res,500,{error:errorText || 'RS-232 printer rejected the job'});
      }
      return send(res, 400, { error:'Unsupported or unconfigured printer connection' });
    }
    return send(res, 404, { error:'Not found' });
  } catch (error) { return send(res, 400, { error:error instanceof Error ? error.message : 'Agent request failed' }, origin); }
});
return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  createAgentServer().listen(PORT, '127.0.0.1', () => console.log(`RxTrace Local Print Agent listening on http://127.0.0.1:${PORT}`));
}
