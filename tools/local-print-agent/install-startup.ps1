$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$agentScript = Join-Path $PSScriptRoot 'line-server.mjs'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = 'RxTrace Local Line Agent'
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$agentScript`"" -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Runs the loopback-only RxTrace Local Line Agent for this Windows user.' -Force | Out-Null
Write-Host "Registered '$taskName' to start when $currentUser signs in. Set RXTRACE_LINE_AGENT_ORIGINS and RXTRACE_LINE_AGENT_DATA_DIR for this user, then sign out and back in or start the task in Task Scheduler."
