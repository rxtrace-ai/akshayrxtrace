import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { createLineAgentServer } from './line-server.mjs';

async function startAgent({ paired = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rxtrace-hardware-test-'));
  await mkdir(dataDir, { recursive: true });
  if (paired) await writeFile(join(dataDir, 'agent.json'), JSON.stringify({
    installation_id: 'test-installation', paired: true, agent_id: 'test-agent', agent_name: 'Test agent',
    company_id: 'company-1', plant_id: 'plant-1', production_line_id: 'line-1',
    cloud_url: 'https://example.test', token: 'test-token-value-that-is-long-enough-for-test-only',
  }));
  const server = await createLineAgentServer({
    dataDir,
    allowedOrigins: new Set(['https://dashboard.example.test']),
    printerDiscovery: async () => [{ name: 'Detected Queue', model: 'Windows driver', status: 'Normal', connection_identifier: 'USB001' }],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ accepted_event_ids: [] }) }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    dataDir,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test('safe discovery lists Windows queues without reporting them connected or queuing unpaired data', async (context) => {
  const agent = await startAgent();
  context.after(agent.close);
  const response = await fetch(`${agent.base}/api/devices/discover`, { method: 'POST' });
  const body = await response.json();
  assert.equal(response.ok, true);
  assert.equal(body.safe_read_only, true);
  const queue = body.items.find((item) => item.device_id === 'windows:Detected Queue');
  assert.equal(queue.detected, true);
  assert.equal(queue.configured, false);
  assert.equal(queue.connected, false);
  assert.equal(queue.status, 'unknown');
  const status = await fetch(`${agent.base}/api/status`).then((result) => result.json());
  assert.equal(status.queued_events, 0);
  const configResponse = await fetch(`${agent.base}/api/devices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: 'plc', model: 'Example PLC' }) });
  assert.equal(configResponse.status, 409);
});

test('paired device configuration is scoped, persisted, and reported unconfigured until an adapter exists', async (context) => {
  const agent = await startAgent({ paired: true });
  context.after(agent.close);
  const config = {
    device_id: 'line-plc-1', name: 'Filler PLC', category: 'plc', manufacturer: 'Example', model: 'PLC-10',
    connection_type: 'ethernet', connection_details: { ip_address: '192.0.2.20', port: 502 }, protocol: 'Modbus TCP',
    parameters: { station_address: '1', rack_slot: '0/1' }, plant_id: 'plant-1', production_line_id: 'line-1',
  };
  const save = await fetch(`${agent.base}/api/devices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config) });
  assert.equal(save.status, 201);
  const saved = await save.json();
  assert.equal(saved.item.connected, false);
  assert.equal(saved.item.friendly_error.startsWith('Not configured'), true);
  assert.equal(saved.item.company_id, 'company-1');
  assert.equal(saved.item.plant_id, 'plant-1');
  assert.equal(saved.item.production_line_id, 'line-1');

  const testResponse = await fetch(`${agent.base}/api/device-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: 'line-plc-1' }) });
  assert.equal(testResponse.status, 409);
  const tested = await testResponse.json();
  assert.equal(tested.connected, false);
  assert.equal(tested.error_code, 'ADAPTER_NOT_CONFIGURED');

  const stored = JSON.parse(await readFile(join(agent.dataDir, 'devices.json'), 'utf8'))[0];
  assert.equal(stored.connection_details.ip_address, '192.0.2.20');
  assert.equal(stored.parameters.station_address, '1');
  assert.equal(stored.company_id, 'company-1');

  const disable = await fetch(`${agent.base}/api/devices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set_enabled', device_id: 'line-plc-1', enabled: false }) });
  assert.equal(disable.ok, true);
  assert.equal((await disable.json()).item.enabled, false);
  const disabledTest = await fetch(`${agent.base}/api/device-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: 'line-plc-1' }) });
  assert.equal(disabledTest.status, 409);
  assert.equal((await disabledTest.json()).error_code, 'DEVICE_DISABLED');
});

test('agent rejects hardware configuration for a different paired line', async (context) => {
  const agent = await startAgent({ paired: true });
  context.after(agent.close);
  const response = await fetch(`${agent.base}/api/devices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: 'sensor', plant_id: 'plant-1', production_line_id: 'other-line' }) });
  assert.equal(response.status, 409);
});

test('safe TCP printer test reports a reachable transport without sending printer data', async (context) => {
  let receivedBytes = 0;
  const listener = net.createServer((socket) => socket.on('data', (chunk) => { receivedBytes += chunk.length; }));
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => listener.close(resolve)));
  const port = listener.address().port;
  const agent = await startAgent({ paired: true });
  context.after(agent.close);
  const saved = await fetch(`${agent.base}/api/devices`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: 'network-printer', name: 'Line printer', category: 'printer', printer_type: 'network', manufacturer: 'Example', model: 'N-1', connection_type: 'ethernet', connection_details: { ip_address: '127.0.0.1', port }, plant_id: 'plant-1', production_line_id: 'line-1' }),
  });
  assert.equal(saved.status, 201);
  const tested = await fetch(`${agent.base}/api/device-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: 'network-printer' }) });
  assert.equal(tested.ok, true);
  const result = await tested.json();
  assert.equal(result.connected, true);
  assert.equal(result.device.status, 'online');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(receivedBytes, 0);
});
