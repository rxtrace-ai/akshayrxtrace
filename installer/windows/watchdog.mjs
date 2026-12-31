import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const installRoot = dirname(fileURLToPath(import.meta.url));
const nodePath = join(installRoot, 'node.exe');
const agentScript = join(installRoot, 'line-server.mjs');
const dataDir = readText(join(installRoot, 'agent-data-dir.txt'), join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'RxTrace', 'LineAgent'));
const origin = readText(join(installRoot, 'rxtrace-origin.txt'), '');
const port = readText(join(installRoot, 'agent-port.txt'), '17832');
const stopPath = join(installRoot, 'agent-stop.marker');
const stoppedPath = join(installRoot, 'agent-stopped.marker');
const childPidPath = join(installRoot, 'agent-child.pid');
const childStartedAtPath = join(installRoot, 'agent-child-started-at.txt');
const watchdogPidPath = join(installRoot, 'agent-watchdog.pid');
const logPath = join(dataDir, 'installer-watchdog.log');

process.env.RXTRACE_LINE_AGENT_ORIGINS = origin;
process.env.RXTRACE_LINE_AGENT_DATA_DIR = dataDir;
process.env.RXTRACE_LINE_AGENT_PORT = port;
rmSync(stoppedPath, { force: true });
writeFileSync(watchdogPidPath, String(process.pid));
writeLog('watchdog_started');

while (!existsSync(stopPath)) {
  let child;
  try {
    child = spawn(nodePath, [agentScript], { cwd: installRoot, env: process.env, windowsHide: true, stdio: 'ignore' });
  } catch (error) {
    writeLog(`node_start_failed ${error instanceof Error ? error.message : 'unknown error'}`);
    await waitBeforeRestart();
    continue;
  }

  writeFileSync(childPidPath, String(child.pid || ''));
  writeFileSync(childStartedAtPath, `${Date.now()} ${child.pid || ''}`);
  const exited = new Promise((resolve) => {
    child.once('error', (error) => resolve({ code: 1, error: error.message }));
    child.once('close', (code, signal) => resolve({ code: code ?? 1, signal }));
  });
  let outcome;
  while (!existsSync(stopPath)) {
    outcome = await Promise.race([exited, delay(500).then(() => null)]);
    if (outcome) break;
  }

  if (existsSync(stopPath) && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await Promise.race([exited, delay(5000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
  rmSync(childPidPath, { force: true });
  if (existsSync(stopPath)) break;
  writeLog(`node_exited code=${outcome?.code ?? 'unknown'}${outcome?.signal ? ` signal=${outcome.signal}` : ''}; restarting_after_5_seconds`);
  await waitBeforeRestart();
}

rmSync(childPidPath, { force: true });
rmSync(watchdogPidPath, { force: true });
writeFileSync(stoppedPath, 'stopped');
writeLog('watchdog_stopped');

function readText(path, fallback) {
  try { return readFileSync(path, 'utf8').trim() || fallback; } catch { return fallback; }
}

function writeLog(message) {
  try { appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`); } catch { /* The agent must still restart if logging fails. */ }
}

async function waitBeforeRestart() {
  for (let i = 0; i < 10 && !existsSync(stopPath); i += 1) await delay(500);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
