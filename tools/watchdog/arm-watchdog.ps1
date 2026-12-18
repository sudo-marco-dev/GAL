<#
.SYNOPSIS
    Starts the Project NER deadman-watchdog.ps1 persistently on Windows.
    Prefers a user-session Interactive Scheduled Task so the watchdog survives
    parent shell / job-object teardown, with a Start-Process fallback.
#>
[CmdletBinding()]
param(
    [string]$WorkspacePath = "f:\Coding_&_Projects\Workspaces\project NER",
    [string]$AntigravityDir = "",
    [string]$TargetConversationId = "auto",
    [int]$IdleTimeoutSeconds = 900,
    [int]$PromptFinishedGraceSeconds = 120,
    [int]$QuotaGraceSeconds = 90,
    [int]$PollIntervalSeconds = 30,
    [int]$ShutdownDelaySeconds = 15,
    [int]$HumanInputGraceSeconds = 90,
    [string]$LogPath = "tools/watchdog/logs/watchdog.log",
    [string]$HeartbeatFile = "tools/watchdog/logs/heartbeat.txt",
    [int]$MaxIterations = 0,
    [string]$TaskName = "ProjectNER-DeadmanWatchdog",
    [switch]$CheckUserInput,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$WatchdogScript = Join-Path $PSScriptRoot "deadman-watchdog.ps1"
if (-not (Test-Path $WatchdogScript)) {
    throw "Watchdog script not found: $WatchdogScript"
}

$WorkspacePath = [System.IO.Path]::GetFullPath($WorkspacePath)
if (-not $AntigravityDir) {
    $AntigravityDir = Join-Path $env:USERPROFILE ".gemini\antigravity"
}

$ResolvedLogPath = if ([System.IO.Path]::IsPathRooted($LogPath)) {
    [System.IO.Path]::GetFullPath($LogPath)
} else {
    [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath $LogPath))
}

$LogDir = Split-Path -Parent $ResolvedLogPath
if ($LogDir -and -not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
}

$StateDir = Join-Path $PSScriptRoot "state"
if (-not (Test-Path $StateDir)) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
}
$PidFile = Join-Path $StateDir "watchdog.pid"
$PauseFile = Join-Path $StateDir "PAUSE"

$pythonCmd = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
$resolvedPython = if ($pythonCmd -and $pythonCmd.Source) { $pythonCmd.Source } else { "" }

if (-not $DryRun) {
    if (Test-Path $PauseFile) {
        Remove-Item -Path $PauseFile -Force -ErrorAction SilentlyContinue
    }
    $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($existingTask) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    }
    if (Test-Path $PidFile) {
        $oldPid = Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($oldPid -match '^\d+$') {
            $oldProc = Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue
            if ($oldProc) {
                Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 300
            }
        }
        Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
    }
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and
        ($_.CommandLine -match '-File\s+["'']?[^"'']*deadman-watchdog\.ps1')
    } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

$psExe = Join-Path $PSHOME "powershell.exe"
$argList = @(
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", "`"$WatchdogScript`"",
    "-WorkspacePath", "`"$WorkspacePath`"",
    "-AntigravityDir", "`"$AntigravityDir`"",
    "-TargetConversationId", "`"$TargetConversationId`"",
    "-IdleTimeoutSeconds", "$IdleTimeoutSeconds",
    "-PromptFinishedGraceSeconds", "$PromptFinishedGraceSeconds",
    "-QuotaGraceSeconds", "$QuotaGraceSeconds",
    "-PollIntervalSeconds", "$PollIntervalSeconds",
    "-ShutdownDelaySeconds", "$ShutdownDelaySeconds",
    "-HumanInputGraceSeconds", "$HumanInputGraceSeconds",
    "-LogPath", "`"$ResolvedLogPath`"",
    "-HeartbeatFile", "`"$HeartbeatFile`""
)

if ($resolvedPython) {
    $argList += @("-PythonExe", "`"$resolvedPython`"")
}
if ($MaxIterations -gt 0) {
    $argList += @("-MaxIterations", "$MaxIterations")
}
if ($CheckUserInput) {
    $argList += "-CheckUserInput"
}
if ($DryRun) {
    $argList += "-DryRun"
}

$argString = $argList -join " "
$launchMethod = "Start-Process"
$launchedPid = $null

if (-not $DryRun) {
    try {
        $userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
        $action = New-ScheduledTaskAction -Execute $psExe -Argument $argString -WorkingDirectory $WorkspacePath
        $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit (New-TimeSpan -Hours 48) `
            -MultipleInstances IgnoreNew `
            -StartWhenAvailable
        Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        Start-ScheduledTask -TaskName $TaskName

        for ($i = 0; $i -lt 20; $i++) {
            Start-Sleep -Milliseconds 250
            $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
                ($_.Name -eq "powershell.exe" -or $_.Name -eq "pwsh.exe") -and
                ($_.CommandLine -match '-File\s+["'']?[^"'']*deadman-watchdog\.ps1')
            } | Select-Object -First 1
            if ($running) {
                $launchedPid = [int]$running.ProcessId
                $launchMethod = "ScheduledTask:$TaskName"
                break
            }
        }
    } catch {
        Write-Warning "Scheduled Task launch failed ($($_.Exception.Message)); falling back to Start-Process."
    }
}

if (-not $launchedPid) {
    $proc = Start-Process -FilePath $psExe -ArgumentList $argList -WindowStyle Hidden -PassThru
    $launchedPid = $proc.Id
    $launchMethod = "Start-Process"
}

$modeLabel = if ($DryRun) { "DRY-RUN" } else { "ARMED" }
Write-Host "Watchdog $modeLabel ($launchMethod) | PID=$launchedPid | Target=$TargetConversationId | PromptGrace=${PromptFinishedGraceSeconds}s | QuotaGrace=${QuotaGraceSeconds}s | IdleFallback=${IdleTimeoutSeconds}s | LogPath=$ResolvedLogPath"
