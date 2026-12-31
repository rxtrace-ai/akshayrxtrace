import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const action = process.argv[2];
const installRoot = resolve(process.env.RXTRACE_INSTALL_ROOT || join(process.env.LOCALAPPDATA || homedir(), 'Programs', 'RxTrace', 'LineAgent'));
const previousRoot = `${installRoot}.previous`;
const stageRoot = `${installRoot}.next`;
const appRoot = dirname(fileURLToPath(import.meta.url));
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const runValueName = 'RxTrace Local Line Agent';
const uninstallKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RxTraceLineAgent';

if (action === 'install') await install();
else if (action === 'uninstall') await uninstall();
else throw new Error('Expected install or uninstall.');

async function install() {
  const origin = normalizeOrigin(process.env.RXTRACE_INSTALL_ORIGIN || '');
  if (!origin) throw new Error('Enter one exact dashboard origin. Production origins need HTTPS; HTTP is allowed only for localhost development.');
  const installerVersion = readText(join(appRoot, 'installer-version.txt'), '1.0.0');
  const agentVersion = readText(join(appRoot, 'agent-version.txt'), '1.2.0');
  const portText = process.env.RXTRACE_TEST_PORT || readText(join(installRoot, 'agent-port.txt'), '17832');
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The Local Line Agent port is invalid.');
  const dataDir = resolve(process.env.RXTRACE_DATA_DIR || chooseDataDirectory());
  const requiredPayload = [
    'node.exe', 'NODE-LICENSE.txt', 'line-server.mjs', 'server.mjs', 'adapters.mjs',
    'installer-helper.mjs', 'watchdog.mjs', 'uninstall.cmd', 'installer-version.txt', 'agent-version.txt',
  ];
  for (const name of requiredPayload) if (!existsSync(join(appRoot, name))) throw new Error(`The setup payload is missing ${name}.`);

  mkdirSync(dirname(installRoot), { recursive: true });
  rmSync(stageRoot, { recursive: true, force: true });
  mkdirSync(stageRoot, { recursive: true });
  for (const name of requiredPayload) {
    const source = join(appRoot, name);
    const destination = join(stageRoot, name);
    if (source.toLowerCase() !== destination.toLowerCase()) {
      const content = readFileSync(source);
      writeFileSync(destination, content);
    }
  }
  writeFileSync(join(stageRoot, 'rxtrace-origin.txt'), origin, 'utf8');
  writeFileSync(join(stageRoot, 'agent-data-dir.txt'), dataDir, 'utf8');
  writeFileSync(join(stageRoot, 'agent-port.txt'), String(port), 'utf8');
  await secureDataDirectory(dataDir);

  if (managedWatchdogPid(installRoot)) await stopManagedAgent(installRoot);
  if (existsSync(previousRoot)) {
    if (existsSync(installRoot)) rmSync(previousRoot, { recursive: true, force: true });
    else renameSync(previousRoot, installRoot);
  }
  if (existsSync(installRoot)) renameSync(installRoot, previousRoot);
  try {
    renameSync(stageRoot, installRoot);
    registerWindowsStartup(installRoot);
    startWatchdog(installRoot);
    if (!(await waitForAgent(port, agentVersion, 30_000))) throw new Error(`The new agent did not become healthy on 127.0.0.1:${port}.`);
  } catch (error) {
    await stopManagedAgent(installRoot).catch(() => {});
    if (process.env.RXTRACE_KEEP_TEST_DIR !== '1') {
      rmSync(installRoot, { recursive: true, force: true });
      if (existsSync(previousRoot)) {
        renameSync(previousRoot, installRoot);
        registerWindowsStartup(installRoot);
        startWatchdog(installRoot);
      } else {
        deleteWindowsStartup(installRoot);
      }
      rmSync(stageRoot, { recursive: true, force: true });
    }
    throw new Error(`${error instanceof Error ? error.message : 'Setup failed.'} Existing pairing and queued events remain in ${dataDir}.`);
  }

  rmSync(previousRoot, { recursive: true, force: true });
  process.stdout.write(`Installed RxTrace Local Line Agent ${installerVersion}; data directory: ${dataDir}\n`);
}

async function uninstall() {
  const dataDir = resolve(process.env.RXTRACE_DATA_DIR || readText(join(installRoot, 'agent-data-dir.txt'), join(process.env.LOCALAPPDATA || homedir(), 'RxTrace', 'LineAgent')));
  let deleteData = process.env.RXTRACE_UNINSTALL_DELETE_DATA === '1';
  if (process.env.RXTRACE_INSTALLER_AUTOMATION !== '1' && process.env.RXTRACE_UNINSTALL_DELETE_DATA === undefined) {
    process.stdout.write('Uninstall RxTrace Local Line Agent?\n');
    process.stdout.write('Press Enter to keep pairing, settings, logs and unsynced events. Type DELETE to remove local data too: ');
    const answer = await readLine();
    deleteData = answer.trim().toUpperCase() === 'DELETE';
  }
  if (managedWatchdogPid(installRoot)) await stopManagedAgent(installRoot);
  deleteWindowsStartup(installRoot);
  const tempCleanup = join(tmpdir(), `rxtrace-line-agent-uninstall-${process.pid}.cmd`);
  const cleanupLines = [
    '@echo off',
    ':retry',
    `if not exist ${quote(join(installRoot, 'installer-helper.mjs'))} goto app_removed`,
    'timeout /t 1 /nobreak >nul',
    `rmdir /s /q ${quote(installRoot)}`,
    'goto retry',
    ':app_removed',
  ];
  if (deleteData) cleanupLines.push(`rmdir /s /q ${quote(dataDir)}`);
  cleanupLines.push(`del /q ${quote(tempCleanup)}`);
  writeFileSync(tempCleanup, `${cleanupLines.join('\r\n')}\r\n`, 'ascii');
  const child = spawn('cmd.exe', ['/d', '/c', tempCleanup], { cwd: tmpdir(), detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  process.stdout.write(deleteData ? 'Agent removed; local agent data will be deleted.\n' : `Agent removed; local agent data kept at ${dataDir}.\n`);
}

function normalizeOrigin(value) {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return '';
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname.toLowerCase());
    if (url.protocol !== 'https:' && !localHttp) return '';
    return url.origin;
  } catch {
    return '';
  }
}

function chooseDataDirectory() {
  const saved = readText(join(installRoot, 'agent-data-dir.txt'), '');
  if (saved) return saved;
  const local = join(process.env.LOCALAPPDATA || homedir(), 'RxTrace', 'LineAgent');
  if (hasAgentData(local)) return local;
  const legacy = join(process.env.USERPROFILE || homedir(), '.rxtrace-line-agent');
  return hasAgentData(legacy) ? legacy : local;
}

function hasAgentData(path) {
  return existsSync(join(path, 'agent.json')) || existsSync(join(path, 'events.json'));
}

async function secureDataDirectory(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const account = currentUserAccount();
  const icacls = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'icacls.exe');
  runAcl(icacls, [dataDir, '/T', '/grant:r', `${account}:F`, '/grant', 'SYSTEM:F', '/C']);
  runAcl(icacls, [dataDir, '/inheritance:r', '/T', '/C']);
  runAcl(icacls, [dataDir, '/inheritance:r', '/grant:r', `${account}:(OI)(CI)F`, '/grant', 'SYSTEM:(OI)(CI)F']);
}

function runAcl(icacls, args) {
  const result = spawnSync(icacls, args, { encoding: 'utf8', windowsHide: true });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.error || result.status !== 0 || /Failed processing [1-9][0-9]* files?/i.test(output)) {
    throw new Error(`Windows could not secure the persistent data directory: ${result.stderr || result.error?.message || result.stdout || 'icacls failed'}`);
  }
}

function currentUserAccount() {
  const whoami = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
  const account = (whoami.stdout || '').trim().split(/\r?\n/).at(-1);
  return account || `${process.env.USERDOMAIN || ''}\\${process.env.USERNAME || ''}`.replace(/^\\/, '');
}

async function stopManagedAgent(root) {
  const stopPath = join(root, 'agent-stop.marker');
  const stoppedPath = join(root, 'agent-stopped.marker');
  const watchdogPid = managedWatchdogPid(root);
  if (!watchdogPid) return;
  rmSync(stoppedPath, { force: true });
  writeFileSync(stopPath, 'stop');
  const deadline = Date.now() + 20_000;
  while (!existsSync(stoppedPath) && Date.now() < deadline) await delay(250);
  if (!existsSync(stoppedPath)) throw new Error('The running agent did not stop safely. Existing app files and data were kept.');
  while (isProcessRunning(watchdogPid) && Date.now() < deadline) await delay(250);
  if (isProcessRunning(watchdogPid)) throw new Error('The agent is still closing. Existing app files and data were kept; retry the upgrade or uninstall in a moment.');
  rmSync(stopPath, { force: true });
  rmSync(stoppedPath, { force: true });
}

function managedWatchdogPid(root) {
  const pidPath = join(root, 'agent-watchdog.pid');
  const pid = Number(readText(pidPath, ''));
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!isProcessRunning(pid)) {
    rmSync(pidPath, { force: true });
    return null;
  }
  return pid;
}

function isProcessRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function registerWindowsStartup(root) {
  const nodePath = join(root, 'node.exe');
  const watcherPath = join(root, 'watchdog.mjs');
  const command = `cmd.exe /d /c start "" /min /b ${quote(nodePath)} ${quote(watcherPath)}`;
  if (process.env.RXTRACE_INSTALLER_AUTOMATION === '1' && process.env.RXTRACE_TEST_USE_WINDOWS_REGISTRY !== '1') {
    writeFileSync(join(root, 'windows-startup-command.test.txt'), command, 'utf8');
    return;
  }
  runReg(['add', runKey, '/v', runValueName, '/t', 'REG_SZ', '/d', command, '/f']);
  runReg(['add', uninstallKey, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'RxTrace Local Line Agent', '/f']);
  runReg(['add', uninstallKey, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', readText(join(root, 'installer-version.txt'), '1.0.0'), '/f']);
  runReg(['add', uninstallKey, '/v', 'Publisher', '/t', 'REG_SZ', '/d', 'RxTrace', '/f']);
  runReg(['add', uninstallKey, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', root, '/f']);
  runReg(['add', uninstallKey, '/v', 'UninstallString', '/t', 'REG_SZ', '/d', `cmd.exe /d /c call ${quote(join(root, 'uninstall.cmd'))}`, '/f']);
  runReg(['add', uninstallKey, '/v', 'NoModify', '/t', 'REG_DWORD', '/d', '1', '/f']);
  runReg(['add', uninstallKey, '/v', 'NoRepair', '/t', 'REG_DWORD', '/d', '1', '/f']);
}

function deleteWindowsStartup(root) {
  if (process.env.RXTRACE_INSTALLER_AUTOMATION === '1' && process.env.RXTRACE_TEST_USE_WINDOWS_REGISTRY !== '1') {
    rmSync(join(root, 'windows-startup-command.test.txt'), { force: true });
    return;
  }
  const result = spawnSync('reg.exe', ['query', runKey, '/v', runValueName], { encoding: 'utf8', windowsHide: true });
  if ((result.stdout || '').toLowerCase().includes(join(root, 'watchdog.mjs').toLowerCase())) {
    spawnSync('reg.exe', ['delete', runKey, '/v', runValueName, '/f'], { stdio: 'ignore', windowsHide: true });
  }
  const location = spawnSync('reg.exe', ['query', uninstallKey, '/v', 'InstallLocation'], { encoding: 'utf8', windowsHide: true });
  if ((location.stdout || '').toLowerCase().includes(root.toLowerCase())) {
    spawnSync('reg.exe', ['delete', uninstallKey, '/f'], { stdio: 'ignore', windowsHide: true });
  }
}

function runReg(args) {
  const result = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`Could not write Windows startup/uninstall registration: ${result.stderr || result.error?.message || 'reg.exe failed'}`);
}

function startWatchdog(root) {
  const env = {
    ...process.env,
    RXTRACE_LINE_AGENT_ORIGINS: readText(join(root, 'rxtrace-origin.txt'), ''),
    RXTRACE_LINE_AGENT_DATA_DIR: readText(join(root, 'agent-data-dir.txt'), ''),
    RXTRACE_LINE_AGENT_PORT: readText(join(root, 'agent-port.txt'), '17832'),
  };
  const child = spawn(join(root, 'node.exe'), [join(root, 'watchdog.mjs')], { cwd: root, env, detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
}

async function waitForAgent(port, expectedVersion, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) {
        const body = await response.json();
        if (body.version === expectedVersion && body.agent === 'rxtrace-local-line-agent') return true;
      }
    } catch { /* The watchdog is still starting or replacing its child. */ }
    await delay(250);
  }
  return false;
}

function readText(path, fallback) {
  try { return readFileSync(path, 'utf8').trim() || fallback; } catch { return fallback; }
}

function quote(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function readLine() {
  return new Promise((resolveAnswer) => {
    let value = '';
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (chunk) => {
      value += chunk;
      resolveAnswer(value.split(/\r?\n/, 1)[0] || '');
    });
  });
}
