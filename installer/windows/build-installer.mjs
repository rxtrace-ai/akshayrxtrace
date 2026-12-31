import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '../..');
const release = JSON.parse(readFileSync(join(scriptDir, 'release.json'), 'utf8'));
const outputDir = join(repoRoot, 'public', 'downloads');
const outputPath = join(outputDir, 'RxTrace-Line-Agent-Setup.exe');
const nodePath = resolve(process.argv.find((value) => value.startsWith('--node-path='))?.slice('--node-path='.length) || process.execPath);
const nodeVersion = execFileSync(nodePath, ['--version'], { encoding: 'utf8' }).trim().replace(/^v/, '');

if (process.platform !== 'win32') throw new Error('The Windows installer must be built on Windows with IExpress.');
if (process.arch !== 'x64') throw new Error('Run this build with the 64-bit Node.js 24.x build environment.');
if (nodeVersion !== release.nodeVersion) throw new Error(`This release pins bundled Node.js ${release.nodeVersion}; found ${nodeVersion}.`);
if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(release.installerVersion) || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(release.agentVersion)) {
  throw new Error('Installer and agent versions in release.json must be full semantic versions.');
}

const nodeHome = dirname(nodePath);
const nodeLicensePath = join(nodeHome, 'LICENSE');
if (!existsSync(nodeLicensePath)) throw new Error(`Node.js license file was not found next to ${nodePath}.`);
const sourceFiles = [
  ['node.exe', nodePath],
  ['NODE-LICENSE.txt', nodeLicensePath],
  ['line-server.mjs', join(repoRoot, 'tools', 'local-print-agent', 'line-server.mjs')],
  ['server.mjs', join(repoRoot, 'tools', 'local-print-agent', 'server.mjs')],
  ['adapters.mjs', join(repoRoot, 'tools', 'local-print-agent', 'adapters.mjs')],
  ['install.cmd', join(scriptDir, 'install.cmd')],
  ['uninstall.cmd', join(scriptDir, 'uninstall.cmd')],
  ['installer-helper.mjs', join(scriptDir, 'installer-helper.mjs')],
  ['watchdog.mjs', join(scriptDir, 'watchdog.mjs')],
];
for (const [, filePath] of sourceFiles) if (!existsSync(filePath)) throw new Error(`Installer input is missing: ${filePath}`);

const workDir = join(tmpdir(), `rxtrace-line-agent-${process.pid}`);
const payloadDir = join(workDir, 'payload');
const sedPath = join(workDir, 'installer.sed');
const iexpressPath = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'iexpress.exe');
rmSync(workDir, { recursive: true, force: true });
mkdirSync(payloadDir, { recursive: true });
mkdirSync(outputDir, { recursive: true });

try {
  for (const [name, filePath] of sourceFiles) copyFileSync(filePath, join(payloadDir, name));
  writeFileSync(join(payloadDir, 'installer-version.txt'), release.installerVersion, 'ascii');
  writeFileSync(join(payloadDir, 'agent-version.txt'), release.agentVersion, 'ascii');
  sourceFiles.push(['installer-version.txt', join(payloadDir, 'installer-version.txt')]);
  sourceFiles.push(['agent-version.txt', join(payloadDir, 'agent-version.txt')]);
  const normalizedTimestamp = new Date('2000-01-01T00:00:00Z');
  for (const [name] of sourceFiles) utimesSync(join(payloadDir, name), normalizedTimestamp, normalizedTimestamp);

  const fileEntries = sourceFiles.map(([name], index) => `%FILE${index}%=`).join('\r\n');
  const fileStrings = sourceFiles.map(([name], index) => `FILE${index}="${name}"`).join('\r\n');
  const sed = [
    '[Version]',
    'Class=IEXPRESS',
    'SEDVersion=3',
    '',
    '[Options]',
    'PackagePurpose=InstallApp',
    'ShowInstallProgramWindow=1',
    'HideExtractAnimation=1',
    'UseLongFileName=1',
    'InsideCompressed=1',
    'CAB_FixedSize=0',
    'CAB_ResvCodeSigning=0',
    'RebootMode=N',
    'InstallPrompt=%InstallPrompt%',
    'DisplayLicense=%DisplayLicense%',
    'FinishMessage=%FinishMessage%',
    'TargetName=%TargetName%',
    'FriendlyName=%FriendlyName%',
    'AppLaunched=%AppLaunched%',
    'PostInstallCmd=<None>',
    'AdminQuietInstCmd=%QuietInstallCommand%',
    'UserQuietInstCmd=%QuietInstallCommand%',
    'SourceFiles=SourceFiles',
    '',
    '[Strings]',
    'InstallPrompt=',
    'DisplayLicense=',
    'FinishMessage=',
    `TargetName="${outputPath}"`,
    `FriendlyName="RxTrace Local Line Agent Setup ${release.installerVersion}"`,
    'AppLaunched="cmd.exe /d /c install.cmd"',
    'QuietInstallCommand="cmd.exe /d /c install.cmd"',
    ...fileStrings.split('\r\n'),
    '',
    '[SourceFiles]',
    `SourceFiles0="${payloadDir}"`,
    '',
    '[SourceFiles0]',
    fileEntries,
    '',
  ].join('\r\n');
  writeFileSync(sedPath, sed, 'ascii');
  execFileSync(iexpressPath, ['/N', '/Q', sedPath], { cwd: payloadDir, stdio: 'inherit' });
  if (!existsSync(outputPath)) throw new Error(`IExpress did not create ${outputPath}.`);

  const sha256 = createHash('sha256').update(readFileSync(outputPath)).digest('hex');
  const manifest = {
    installerVersion: release.installerVersion,
    agentVersion: release.agentVersion,
    nodeVersion,
    architecture: release.architecture,
    minimumWindows: release.minimumWindows,
    fileName: 'RxTrace-Line-Agent-Setup.exe',
    sizeBytes: statSync(outputPath).size,
    sha256,
  };
  writeFileSync(join(outputDir, 'windows-agent-release.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ outputPath, ...manifest }, null, 2)}\n`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
