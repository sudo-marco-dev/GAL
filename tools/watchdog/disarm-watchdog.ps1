<#
.SYNOPSIS
    Stops any running deadman-watchdog.ps1 processes and aborts any pending Windows shutdown.
#>
[CmdletBinding()]
param(
    [string]$TaskName = "ProjectNER-DeadmanWatchdog"
)

$ErrorActionPreference = "SilentlyContinue"
$StateDir = Join-Path $PSScriptRoot "state"
$PidFile = Join-Path $StateDir "watchdog.pid"

& shutdown.exe /a 2>$null | Out-Null

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Stopped and removed Scheduled Task '$TaskName'."
}

if (Test-Path $PidFile) {
    $pidVal = Get-Content $PidFile | Select-Object -First 1
    if ($pidVal -match '^\d+$') {
        Stop-Process -Id ([int]$pidVal) -Force -ErrorAction SilentlyContinue
        Write-Host "Stopped watchdog PID $pidVal."
    }
    Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
}

Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and
    ($_.CommandLine -match '-File\s+["'']?[^"'']*deadman-watchdog\.ps1')
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped watchdog process PID $($_.ProcessId)."
}

Write-Host "Watchdog DISARMED."
