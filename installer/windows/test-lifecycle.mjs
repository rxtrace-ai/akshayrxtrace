import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('The Windows lifecycle suite must run on Windows.');

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolveRepoRoot(scriptDir);
const downloadDir = join(repoRoot, 'public', 'downloads');
const installerPath = join(downloadDir, 'RxTrace-Line-Agent-Setup.exe');
const releasePath = join(downloadDir, 'windows-agent-release.json');
const release = JSON.parse(readFileSync(releasePath, 'utf8'));
assert.ok(existsSync(installerPath), 'Build the Windows setup artifact before running lifecycle tests.');
assert.equal(release.architecture, 'x64');
assert.equal(await hashFile(installerPath), release.sha256, 'Installer SHA-256 must match the public release manifest.');

const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const valueName = 'RxTrace Local Line Agent';
const originalStartup = queryStartupValue();
const testRoot = mkdtempSync(join(tmpdir(), 'rxtrace-line-agent-installer-test-'));
const payloadDir = join(testRoot, 'setup-payload');
mkdirSync(payloadDir);
const installRoot = join(testRoot, 'installed-agent');
const dataDir = join(testRoot, 'persistent-agent-data');
const cloudPort = await getFreePort();
const agentPort = await getFreePort();
const cloudOrigin = `http://127.0.0.1:${cloudPort}`;
const cloudRequests = { pair: 0, events: 0 };
const cloud = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  if (req.method === 'POST' && req.url === '/api/line-agents/pair') {
    cloudRequests.pair += 1;
    assert.equal(input.pairing_code, 'A'.repeat(40));
    assert.match(input.token_hash, /^[a-f0-9]{64}$/);
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ item: { agent_id: 'installer-test-agent', name: 'Installer test', company_id: 'synthetic-company', plant_id: 'synthetic-plant', production_line_id: 'synthetic-line' } }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/line-agents/events') {
    cloudRequests.events += 1;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Synthetic offline test: leave the event queued.' }));
    return;
  }
  res.writeHead(404);
  res.end();
});

const installEnv = {
  ...process.env,
  RXTRACE_INSTALLER_AUTOMATION: '1',
  RXTRACE_INSTALL_ROOT: installRoot,
  RXTRACE_DATA_DIR: dataDir,
  RXTRACE_INSTALL_ORIGIN: cloudOrigin,
  RXTRACE_TEST_PORT: String(agentPort),
  RXTRACE_TEST_USE_WINDOWS_REGISTRY: process.env.RXTRACE_TEST_USE_WINDOWS_REGISTRY || '0',
};

try {
  await listen(cloud, cloudPort);
  run(installerPath, ['/Q', '/C', `/T:${payloadDir}`], { env: installEnv, timeout: 180_000 });
  assert.deepEqual(
    readdirSync(payloadDir).sort(),
    ['NODE-LICENSE.txt', 'adapters.mjs', 'agent-version.txt', 'install.cmd', 'installer-helper.mjs', 'installer-version.txt', 'line-server.mjs', 'node.exe', 'server.mjs', 'uninstall.cmd', 'watchdog.mjs'].sort(),
    'The setup contains only the runtime, agent source, installer support files, and Node license.',
  );
  run(join(process.env.WINDIR || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', 'install.cmd'], { env: installEnv, cwd: payloadDir, timeout: 60_000 });
  assert.ok(existsSync(join(installRoot, 'node.exe')), 'Fresh setup installs the bundled Node runtime.');
  assert.ok(existsSync(join(installRoot, 'line-server.mjs')), 'Fresh setup installs the Local Line Agent.');
  assert.ok(existsSync(join(dataDir, 'rxtrace-origin.txt')) === false, 'Customer origin configuration stays with app metadata, not a release payload.');
  assert.equal(await waitForAgent(agentPort, 25_000), true, 'Fresh install and automatic first startup expose a healthy local agent.');
  if (installEnv.RXTRACE_TEST_USE_WINDOWS_REGISTRY === '1') {
    assert.match(queryStartupValue() || '', new RegExp(escapeRegExp(installRoot), 'i'), 'Setup registers automatic Windows sign-in startup.');
  } else {
    assert.match(readFileSync(join(installRoot, 'windows-startup-command.test.txt'), 'utf8'), new RegExp(escapeRegExp(installRoot), 'i'), 'Setup generates the automatic Windows sign-in startup command.');
  }
  process.stdout.write('PASS fresh install, bundled runtime, first startup, and automatic sign-in registration\n');

  const pairResponse = await fetch(`http://127.0.0.1:${agentPort}/api/pair`, {
    method: 'POST',
    headers: { Origin: cloudOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairing_code: 'A'.repeat(40), cloud_url: cloudOrigin, agent_name: 'Installer test' }),
  });
  assert.equal(pairResponse.status, 201);
  assert.equal((await pairResponse.json()).paired, true);
  assert.equal(cloudRequests.pair, 1);
  const scanResponse = await fetch(`http://127.0.0.1:${agentPort}/api/scan-events`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'SYNTHETIC-UNSYNCED-TEST-EVENT', source: 'installer-lifecycle-test' }),
  });
  assert.equal(scanResponse.status, 202);
  assert.equal((await scanResponse.json()).queued_events, 1);
  assert.equal((await fetch(`http://127.0.0.1:${agentPort}/api/status`).then((response) => response.json())).paired, true);
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'agent.json'), 'utf8')).paired, true, 'Pairing must persist in the selected data directory.');
  process.stdout.write('PASS existing pairing API and preservation of a synthetic unsynced event\n');

  const firstStartedAt = readFileSync(join(installRoot, 'agent-child-started-at.txt'), 'utf8').trim();
  const firstPid = await readAgentPid(installRoot);
  const killResult = run('taskkill.exe', ['/PID', String(firstPid), '/T', '/F'], { timeout: 15_000, allowNonZero: true });
  assert.equal(killResult.status, 0, `The lifecycle test must be able to terminate its isolated agent process: ${killResult.stderr || killResult.stdout || ''}`);
  assert.equal(await waitForAgentRestart(agentPort, 25_000, firstStartedAt), true, 'The watchdog restarts the agent after the process exits.');
  const restartedStatus = await getAgentStatus(agentPort);
  assert.equal(restartedStatus.paired, true);
  assert.equal(restartedStatus.queued_events, 1);
  process.stdout.write('PASS restart recovery after agent termination with pairing and queued event intact\n');

  run(join(process.env.WINDIR || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', 'install.cmd'], { env: installEnv, cwd: payloadDir, timeout: 60_000 });
  assert.equal(await waitForAgent(agentPort, 25_000), true, 'The upgraded installation starts successfully.');
  const upgradedStatus = await getAgentStatus(agentPort);
  const upgradedProfile = JSON.parse(readFileSync(join(dataDir, 'agent.json'), 'utf8'));
  const installedDataDir = readFileSync(join(installRoot, 'agent-data-dir.txt'), 'utf8').trim();
  const upgradedEvents = JSON.parse(readFileSync(join(dataDir, 'events.json'), 'utf8'));
  assert.equal(upgradedStatus.paired, true);
  assert.equal(upgradedStatus.queued_events, 1);
  assert.equal(upgradedProfile.paired, true, 'Upgrade preserves the persisted pairing profile.');
  assert.equal(installedDataDir, dataDir, 'Upgrade keeps using the persistent data directory.');
  assert.equal(upgradedEvents.length, 1, 'Upgrade preserves the persisted unsynced event file.');
  assert.equal(cloudRequests.pair, 1, 'Upgrade must not re-pair or replace the local token.');
  process.stdout.write('PASS in-place upgrade preserves pairing and the unsynced event queue\n');

  run(join(process.env.WINDIR || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', 'uninstall.cmd'], {
    env: { ...installEnv, RXTRACE_UNINSTALL_DELETE_DATA: '0' },
    cwd: installRoot,
    timeout: 30_000,
  });
  assert.equal(await waitFor(() => !existsSync(installRoot), 20_000), true, 'Uninstall removes app files.');
  assert.equal(queryStartupValue(), originalStartup, 'Lifecycle tests restore the workstation startup registry.');
  assert.equal(existsSync(join(dataDir, 'agent.json')), true, 'Safe uninstall keeps local pairing data by default.');
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'agent.json'), 'utf8')).paired, true);
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'events.json'), 'utf8')).length, 1, 'Safe uninstall keeps unsynced events.');
  process.stdout.write('PASS uninstall removes app/startup and keeps paired data plus unsynced events\n');
} finally {
  try {
    if (process.env.RXTRACE_KEEP_TEST_DIR === '1') throw new Error('keep-test-directory');
    if (existsSync(join(installRoot, 'uninstall.cmd'))) {
      run(join(process.env.WINDIR || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', 'uninstall.cmd'], {
        env: { ...installEnv, RXTRACE_UNINSTALL_DELETE_DATA: '0' }, cwd: installRoot, timeout: 30_000, allowNonZero: true,
      });
    }
  } catch { /* Test cleanup is best effort; the original startup value is restored below. */ }
  restoreStartupValue(originalStartup);
  await close(cloud);
  if (process.env.RXTRACE_KEEP_TEST_DIR === '1') {
    process.stderr.write(`Preserved lifecycle test directory: ${testRoot}\n`);
  } else {
    const account = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true }).stdout.trim().split(/\r?\n/).at(-1);
    spawnSync(join(process.env.WINDIR || 'C:\\Windows', 'System32', 'icacls.exe'), [testRoot, '/grant', `${account}:(OI)(CI)F`, '/T', '/C'], { stdio: 'ignore', windowsHide: true });
    try { rmSync(testRoot, { recursive: true, force: true }); } catch { process.stderr.write(`Test cleanup could not remove ${testRoot}.\n`); }
  }
}

async function getAgentStatus(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/status`);
  assert.equal(response.ok, true);
  return response.json();
}

async function waitForAgent(port, timeout) {
  return waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (!response.ok) return false;
      const status = await response.json();
      return status.version === release.agentVersion;
    } catch { return false; }
  }, timeout);
}

async function waitForAgentRestart(port, timeout, priorStartedAt) {
  return waitFor(async () => {
    try {
      const startedAt = readFileSync(join(installRoot, 'agent-child-started-at.txt'), 'utf8').trim();
      if (!startedAt || startedAt === priorStartedAt) return false;
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (!response.ok) return false;
      const status = await response.json();
      return status.version === release.agentVersion;
    } catch { return false; }
  }, timeout);
}

async function readAgentPid(root) {
  return waitFor(async () => {
    try {
      const value = readFileSync(join(root, 'agent-child.pid'), 'utf8').trim();
      return /^\d+$/.test(value) ? Number(value) : false;
    } catch { return false; }
  }, 10_000).then((result) => {
    if (!result) throw new Error('The agent watchdog did not publish its child process ID.');
    return result;
  });
}

async function waitFor(predicate, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function getFreePort() {
  const server = http.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a test port.');
  await close(server);
  return address.port;
}

function queryStartupValue() {
  const result = spawnSync('reg.exe', ['query', key, '/v', valueName], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) return null;
  const line = (result.stdout || '').split(/\r?\n/).find((entry) => entry.includes(valueName) && entry.includes('REG_SZ'));
  return line ? line.slice(line.indexOf('REG_SZ') + 'REG_SZ'.length).trim() : null;
}

function restoreStartupValue(value) {
  if (value === null) {
    spawnSync('reg.exe', ['delete', key, '/v', valueName, '/f'], { stdio: 'ignore', windowsHide: true });
  } else {
    spawnSync('reg.exe', ['add', key, '/v', valueName, '/t', 'REG_SZ', '/d', value, '/f'], { stdio: 'ignore', windowsHide: true });
  }
}

function run(file, args, { env = process.env, cwd, timeout = 30_000, allowNonZero = false } = {}) {
  const result = spawnSync(file, args, { env, cwd, timeout, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowNonZero) throw new Error(`${file} exited ${result.status}: ${result.stderr || result.stdout || ''}`);
  return result;
}

async function hashFile(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

async function listen(server, port) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
}

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolve) => server.close(resolve));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveRepoRoot(from) {
  return resolve(from, '../..');
}
