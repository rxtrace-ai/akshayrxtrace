import { afterEach, describe, expect, it } from 'vitest';
import { createAgentServer } from './server.mjs';

const servers: Array<ReturnType<typeof createAgentServer>> = [];
async function openAgent(printers: unknown[]) {
  const server = createAgentServer({ allowedOrigins: new Set(['https://rxtrace.example']), printerDiscovery: async () => printers });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Agent did not start');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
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
});
