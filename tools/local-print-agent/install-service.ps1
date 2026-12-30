param([string]$ServiceName = 'RxTraceLocalLineAgent')

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$agentScript = Join-Path $PSScriptRoot 'line-server.mjs'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$nssm = $env:NSSM_PATH
if (-not $nssm) {
  $nssmCommand = Get-Command nssm.exe -ErrorAction SilentlyContinue
  if ($nssmCommand) { $nssm = $nssmCommand.Source }
}
if (-not $nssm -or -not (Test-Path -LiteralPath $nssm)) {
  throw 'NSSM was not found. Install NSSM and set NSSM_PATH to nssm.exe, or use npm run line-agent:install-startup.'
}
if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell window.'
}

$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) { throw "Service $ServiceName already exists. Remove it with NSSM before reinstalling." }
& $nssm install $ServiceName $node $agentScript
if ($LASTEXITCODE -ne 0) { throw 'NSSM could not create the Local Line Agent service.' }
& $nssm set $ServiceName AppDirectory $repoRoot
& $nssm set $ServiceName Start SERVICE_AUTO_START
& $nssm set $ServiceName AppExit Default Restart
& $nssm set $ServiceName AppRestartDelay 5000
$logDirectory = Join-Path $env:ProgramData 'RxTrace\LineAgent\logs'
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
& $nssm set $ServiceName AppStdout (Join-Path $logDirectory 'stdout.log')
& $nssm set $ServiceName AppStderr (Join-Path $logDirectory 'stderr.log')
Write-Host "Created $ServiceName. Before starting it, set the service Log On account to the workstation account that owns the printer queues and configure RXTRACE_LINE_AGENT_ORIGINS and RXTRACE_LINE_AGENT_DATA_DIR for that account."
