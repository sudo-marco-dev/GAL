<#
.SYNOPSIS
    Reports running deadman-watchdog.ps1 process(es), Scheduled Task status, status.json, and recent logs.
#>
[CmdletBinding()]
param(
    [string]$WorkspacePath = "f:\Coding_&_Projects\Workspaces\project NER",
    [string]$LogPath = "tools/watchdog/logs/watchdog.log",
    [string]$TaskName = "ProjectNER-DeadmanWatchdog",
    [int]$TailLines = 20
)

$ErrorActionPreference = "SilentlyContinue"

$WorkspacePath = [System.IO.Path]::GetFullPath($WorkspacePath)
$ResolvedLogPath = if ([System.IO.Path]::IsPathRooted($LogPath)) {
    [System.IO.Path]::GetFullPath($LogPath)
} else {
    [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath $LogPath))
}

$StateDir = Join-Path $PSScriptRoot "state"
$StatusFile = Join-Path $StateDir "status.json"

$runningProcs = @(Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and
    ($_.CommandLine -match '-File\s+["'']?[^"'']*deadman-watchdog\.ps1')
})

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$taskState = if ($task) { $task.State.ToString() } else { "NotRegistered" }

if ($runningProcs.Count -gt 0) {
    Write-Host "Watchdog Process : RUNNING ($($runningProcs.Count) instance(s))"
    foreach ($p in $runningProcs) {
        Write-Host "  PID=$($p.ProcessId) | ParentPID=$($p.ParentProcessId)"
    }
} else {
    Write-Host "Watchdog Process : STOPPED"
}
Write-Host "Scheduled Task   : $TaskName ($taskState)"
Write-Host "Log Path         : $ResolvedLogPath"

if (Test-Path $StatusFile) {
    Write-Host "--- Status Snapshot ($StatusFile) ---"
    Get-Content -Path $StatusFile -Raw
}

if (Test-Path $ResolvedLogPath) {
    Write-Host "--- Recent Log ($TailLines lines) ---"
    Get-Content -Path $ResolvedLogPath -Tail $TailLines
} else {
    Write-Host "Log file does not exist yet: $ResolvedLogPath"
}
