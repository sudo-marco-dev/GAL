<#
.SYNOPSIS
    Deadman's switch watchdog for unattended Project NER runs (PowerShell 5.1 compatible).

.DESCRIPTION
    Polls workspace worker processes via Get-CimInstance Win32_Process, workspace file
    modification times, optional heartbeat file mtime, and optional Win32 GetLastInputInfo
    user input. When all activity signals remain idle for -IdleTimeoutSeconds, safely
    closes non-system user GUI apps (excluding self and ancestor chain) and executes
    Stop-Computer -Force (with shutdown.exe /s /f /t 0 fallback).
#>
[CmdletBinding()]
param(
    [string]$WorkspacePath = "f:\Coding_&_Projects\Workspaces\project NER",
    [int]$IdleTimeoutSeconds = 900,
    [int]$PollIntervalSeconds = 30,
    [string]$LogPath = "tools/watchdog/logs/watchdog.log",
    [string]$HeartbeatFile = "tools/watchdog/logs/heartbeat.txt",
    [int]$MaxIterations = 0,
    [switch]$DryRun,
    [switch]$CheckUserInput
)

$ErrorActionPreference = "SilentlyContinue"

if ($IdleTimeoutSeconds -lt 1) { $IdleTimeoutSeconds = 1 }
if ($PollIntervalSeconds -lt 1) { $PollIntervalSeconds = 1 }

# Normalize workspace, log, and heartbeat paths
try {
    $WorkspacePath = [System.IO.Path]::GetFullPath($WorkspacePath)
} catch {}

if ([System.IO.Path]::IsPathRooted($LogPath)) {
    $ResolvedLogPath = [System.IO.Path]::GetFullPath($LogPath)
} else {
    $ResolvedLogPath = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath $LogPath))
}

if ([string]::IsNullOrWhiteSpace($HeartbeatFile)) {
    $ResolvedHeartbeatFile = ""
} elseif ([System.IO.Path]::IsPathRooted($HeartbeatFile)) {
    $ResolvedHeartbeatFile = [System.IO.Path]::GetFullPath($HeartbeatFile)
} else {
    $ResolvedHeartbeatFile = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath $HeartbeatFile))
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
$StatusFile = Join-Path $StateDir "status.json"
$PauseFile = Join-Path $StateDir "PAUSE"

$RepoLogsDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "logs"))
$RepoStateDir = [System.IO.Path]::GetFullPath($StateDir)
$WsLogsDir = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath "tools\watchdog\logs"))
$WsStateDir = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath "tools\watchdog\state"))

if ($CheckUserInput -and -not ("WatchdogUserInput" -as [type])) {
    $idleInputSource = @"
using System;
using System.Runtime.InteropServices;

public static class WatchdogUserInput {
    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    public static double GetIdleSeconds() {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) {
            return double.MaxValue;
        }
        uint idleTicks = unchecked((uint)Environment.TickCount - lii.dwTime);
        return idleTicks / 1000.0;
    }
}
"@
    Add-Type -TypeDefinition $idleInputSource -Language CSharp
}

function Write-WatchdogLog {
    param(
        [string]$Message,
        [string]$Level = "INFO"
    )
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "[$ts] [$Level] $Message"
    Add-Content -Path $ResolvedLogPath -Value $line -Encoding UTF8
    if ($DryRun) {
        Write-Host $line
    }
}

function Write-StatusSnapshot {
    param(
        [string]$State,
        [datetime]$StartedAt,
        [double]$IdleElapsedSec,
        [string[]]$ActiveReasons,
        [string[]]$WouldCloseApps
    )
    $payload = [ordered]@{
        pid                = $PID
        state              = $State
        dryRun             = [bool]$DryRun
        workspacePath      = $WorkspacePath
        logPath            = $ResolvedLogPath
        idleTimeoutSeconds = $IdleTimeoutSeconds
        pollIntervalSeconds = $PollIntervalSeconds
        checkUserInput     = [bool]$CheckUserInput
        startedAt          = $StartedAt.ToString("o")
        idleElapsedSec     = [math]::Round($IdleElapsedSec, 2)
        activeReasons      = $ActiveReasons
        wouldCloseApps     = $WouldCloseApps
        updatedAt          = (Get-Date).ToString("o")
    }
    $payload | ConvertTo-Json -Depth 4 | Set-Content -Path $StatusFile -Encoding UTF8
}

function Get-AncestorPidSet {
    param(
        [int]$StartPid,
        [object[]]$AllCimProcesses
    )
    $parentMap = @{}
    foreach ($p in $AllCimProcesses) {
        $parentMap[[int]$p.ProcessId] = [int]$p.ParentProcessId
    }

    $excluded = New-Object 'System.Collections.Generic.HashSet[int]'
    $curr = $StartPid
    while ($curr -gt 0 -and -not $excluded.Contains($curr)) {
        [void]$excluded.Add($curr)
        if ($parentMap.ContainsKey($curr)) {
            $curr = $parentMap[$curr]
        } else {
            break
        }
    }
    return $excluded
}

function Test-IsPersistentIdeOrMcpProcess {
    param(
        [string]$Name,
        [string]$CommandLine
    )
    if ($Name -like "language_server*" -or $Name -eq "Antigravity.exe") {
        return $true
    }
    if (-not $CommandLine) {
        return $false
    }
    if ($Name -eq "adb.exe" -and $CommandLine -match 'fork-server') {
        return $true
    }
    $ignoredMarkers = @(
        "deadman-watchdog.ps1",
        "arm-watchdog.ps1",
        "watchdog-status.ps1",
        "disarm-watchdog.ps1",
        "agy-fast\dist\mcp-server.mjs",
        "agy-fast/dist/mcp-server.mjs",
        "@supabase\mcp-server-supabase",
        "@supabase/mcp-server-supabase",
        "chrome-devtools-mcp",
        "firebase-tools",
        "rea.mjs`" mcp",
        "rea.mjs mcp"
    )
    foreach ($marker in $ignoredMarkers) {
        if ($CommandLine -match [regex]::Escape($marker)) {
            return $true
        }
    }
    return $false
}

function Get-ActiveWorkerProcesses {
    param(
        [object[]]$AllCimProcesses,
        [System.Collections.Generic.HashSet[int]]$ExcludedPids
    )
    $active = New-Object 'System.Collections.Generic.List[string]'

    $wsNorm = $WorkspacePath.TrimEnd('\', '/')
    $wsBackPattern = [regex]::Escape($wsNorm)
    $wsFwdPattern = [regex]::Escape($wsNorm.Replace('\', '/'))
    $isProjectNerWorkspace = ($wsNorm -match '(?i)project NER$')

    $workerExes = @(
        "node.exe", "python.exe", "python3.exe", "adb.exe",
        "pwsh.exe", "powershell.exe", "cmd.exe", "esbuild.exe",
        "git.exe", "vitest.exe", "tsc.exe", "rea.exe", "rea-agents.exe"
    )
    $projectCmdPattern = '(?i)(project NER|vitest|typescript[/\\]bin[/\\]tsc|\btsc\b|\bvite\b|\btsx\b|rea-agents|inspect_replay|apps[/\\]server|apps[/\\]web)'

    foreach ($p in $AllCimProcesses) {
        $procId = [int]$p.ProcessId
        if ($ExcludedPids.Contains($procId)) { continue }

        $name = [string]$p.Name
        if ($workerExes -notcontains $name) { continue }

        $cmd = [string]$p.CommandLine
        if ([string]::IsNullOrWhiteSpace($cmd)) { continue }
        if (Test-IsPersistentIdeOrMcpProcess -Name $name -CommandLine $cmd) { continue }

        $matchesWorkspace = ($cmd -match $wsBackPattern) -or ($cmd -match $wsFwdPattern)
        $matchesProjectTools = $isProjectNerWorkspace -and ($cmd -match $projectCmdPattern)

        if ($matchesWorkspace -or $matchesProjectTools) {
            $active.Add("$name($procId)")
        }
    }

    return $active.ToArray()
}

function Get-NewestWorkspaceWriteUtc {
    $latest = [datetime]::MinValue
    if (-not (Test-Path $WorkspacePath)) {
        return $latest
    }

    $skipDirs = @(".git", "node_modules")
    $stack = New-Object 'System.Collections.Generic.Stack[string]'
    $stack.Push($WorkspacePath)

    while ($stack.Count -gt 0) {
        $dir = $stack.Pop()
        $fullDir = [System.IO.Path]::GetFullPath($dir)
        if ($fullDir -eq $RepoLogsDir -or $fullDir -eq $RepoStateDir -or $fullDir -eq $WsLogsDir -or $fullDir -eq $WsStateDir) {
            continue
        }

        try {
            foreach ($filePath in [System.IO.Directory]::EnumerateFiles($fullDir)) {
                if ($ResolvedLogPath -and ([System.IO.Path]::GetFullPath($filePath) -eq $ResolvedLogPath)) {
                    continue
                }
                try {
                    $wt = [System.IO.File]::GetLastWriteTimeUtc($filePath)
                    if ($wt -gt $latest) {
                        $latest = $wt
                    }
                } catch {}
            }

            foreach ($subDir in [System.IO.Directory]::EnumerateDirectories($fullDir)) {
                $leaf = [System.IO.Path]::GetFileName($subDir)
                if ($skipDirs -contains $leaf) { continue }
                $stack.Push($subDir)
            }
        } catch {}
    }

    return $latest
}

function Get-FilteredGuiApps {
    param(
        [System.Collections.Generic.HashSet[int]]$ExcludedPids
    )
    $criticalSystemProcs = @(
        "explorer", "dwm", "csrss", "wininit", "winlogon",
        "services", "lsass", "smss", "svchost", "System",
        "Idle", "conhost"
    )

    $candidates = @()
    foreach ($proc in (Get-Process -ErrorAction SilentlyContinue)) {
        if ($proc.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        if ($ExcludedPids.Contains([int]$proc.Id)) { continue }
        if ($criticalSystemProcs -contains $proc.ProcessName) { continue }
        $candidates += $proc
    }
    return $candidates
}

if (-not $DryRun) {
    if (Test-Path $PidFile) {
        $existingPidRaw = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($existingPidRaw -match '^\d+$') {
            $existingProc = Get-Process -Id ([int]$existingPidRaw) -ErrorAction SilentlyContinue
            if ($existingProc -and $existingProc.Id -ne $PID) {
                Write-WatchdogLog "Watchdog already running under PID $existingPidRaw; exiting duplicate instance." "WARN"
                exit 0
            }
        }
    }
    Set-Content -Path $PidFile -Value $PID -Encoding ASCII
}

$StartedAt = Get-Date
$IdleStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$ActivityWindowSec = $PollIntervalSeconds * 2

Write-WatchdogLog "Watchdog started (PID=$PID, DryRun=$DryRun, WorkspacePath='$WorkspacePath', IdleTimeoutSeconds=$IdleTimeoutSeconds, PollIntervalSeconds=$PollIntervalSeconds, MaxIterations=$MaxIterations, CheckUserInput=$CheckUserInput)" "INFO"
Write-StatusSnapshot -State "monitoring" -StartedAt $StartedAt -IdleElapsedSec 0 -ActiveReasons @("startup") -WouldCloseApps @()

$Iteration = 0
try {
    while ($true) {
        Start-Sleep -Seconds $PollIntervalSeconds
        $Iteration++

        $nowUtc = [datetime]::UtcNow
        $activeReasons = New-Object 'System.Collections.Generic.List[string]'

        if (Test-Path $PauseFile) {
            $activeReasons.Add("pause_file")
        }

        # 1. Inspect processes via Get-CimInstance Win32_Process (PS 5.1 safe)
        $allCimProcs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
        $excludedPids = Get-AncestorPidSet -StartPid $PID -AllCimProcesses $allCimProcs
        $activeWorkers = @(Get-ActiveWorkerProcesses -AllCimProcesses $allCimProcs -ExcludedPids $excludedPids)
        foreach ($w in $activeWorkers) {
            $activeReasons.Add("worker:$w")
        }

        # 2. Check newest LastWriteTime across workspace files (excluding watchdog logs, .git, node_modules)
        $newestWsUtc = Get-NewestWorkspaceWriteUtc
        if ($newestWsUtc -gt [datetime]::MinValue) {
            $wsAgeSec = ($nowUtc - $newestWsUtc).TotalSeconds
            if ($wsAgeSec -le $ActivityWindowSec) {
                $activeReasons.Add(("workspace_mtime:{0:N1}s" -f [math]::Max(0.0, $wsAgeSec)))
            }
        }

        # 3. Check optional HeartbeatFile mtime
        if ($ResolvedHeartbeatFile -and (Test-Path $ResolvedHeartbeatFile)) {
            $hbUtc = [System.IO.File]::GetLastWriteTimeUtc($ResolvedHeartbeatFile)
            $hbAgeSec = ($nowUtc - $hbUtc).TotalSeconds
            if ($hbAgeSec -le $ActivityWindowSec) {
                $activeReasons.Add(("heartbeat_mtime:{0:N1}s" -f [math]::Max(0.0, $hbAgeSec)))
            }
        }

        # 4. Optional Win32 GetLastInputInfo user input check
        if ($CheckUserInput) {
            $userIdleSec = [WatchdogUserInput]::GetIdleSeconds()
            if ($userIdleSec -lt $ActivityWindowSec) {
                $activeReasons.Add(("user_input:{0:N1}s" -f $userIdleSec))
            }
        }

        if ($activeReasons.Count -gt 0) {
            $IdleStopwatch.Restart()
            $idleElapsedSec = 0.0
        } else {
            $idleElapsedSec = $IdleStopwatch.Elapsed.TotalSeconds
        }

        $guiApps = @(Get-FilteredGuiApps -ExcludedPids $excludedPids)
        $guiAppLabels = @($guiApps | ForEach-Object {
            if ($_.MainWindowTitle) {
                "$($_.ProcessName) (PID=$($_.Id): $($_.MainWindowTitle))"
            } else {
                "$($_.ProcessName) (PID=$($_.Id))"
            }
        })

        $reasonsSummary = if ($activeReasons.Count -gt 0) { $activeReasons -join ", " } else { "none" }
        $appsSummary = if ($guiAppLabels.Count -gt 0) { $guiAppLabels -join "; " } else { "none" }
        $idleRounded = [math]::Round($idleElapsedSec, 1)

        Write-WatchdogLog "Poll #$Iteration | idleElapsedSec=$idleRounded/$IdleTimeoutSeconds | activeReasons=[$reasonsSummary] | wouldCloseApps=$($guiAppLabels.Count) [$appsSummary]" "INFO"
        Write-StatusSnapshot -State $(if ($activeReasons.Count -gt 0) { "active" } else { "idle_countdown" }) -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -ActiveReasons $activeReasons.ToArray() -WouldCloseApps $guiAppLabels

        if ($idleElapsedSec -ge $IdleTimeoutSeconds) {
            if ($DryRun) {
                Write-WatchdogLog "[DRY-RUN] Idle timeout reached. Would force-close user GUI apps: [$appsSummary] and execute: Stop-Computer -Force" "WARN"
                Write-StatusSnapshot -State "dryrun_triggered" -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -ActiveReasons @() -WouldCloseApps $guiAppLabels
                exit 0
            }

            Write-WatchdogLog "Idle timeout reached ($idleRounded s >= $IdleTimeoutSeconds s). Closing $($guiApps.Count) user GUI app(s) and shutting down Windows." "WARN"
            foreach ($appProc in $guiApps) {
                try {
                    Write-WatchdogLog "Closing GUI app: $($appProc.ProcessName) (PID=$($appProc.Id))" "WARN"
                    $null = $appProc.CloseMainWindow()
                } catch {}
            }
            if ($guiApps.Count -gt 0) {
                Start-Sleep -Milliseconds 1000
                foreach ($appProc in $guiApps) {
                    try {
                        $stillRunning = Get-Process -Id $appProc.Id -ErrorAction SilentlyContinue
                        if ($stillRunning -and -not $stillRunning.HasExited) {
                            Stop-Process -Id $appProc.Id -Force -ErrorAction SilentlyContinue
                        }
                    } catch {}
                }
            }

            Write-StatusSnapshot -State "shutting_down" -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -ActiveReasons @() -WouldCloseApps $guiAppLabels
            if (Test-Path $PidFile) {
                Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
            }

            Write-WatchdogLog "Executing: Stop-Computer -Force" "WARN"
            try {
                Stop-Computer -Force -ErrorAction Stop
            } catch {
                Write-WatchdogLog "Stop-Computer failed ($($_.Exception.Message)); falling back to shutdown.exe /s /f /t 0" "WARN"
                & shutdown.exe /s /f /t 0
            }
            exit 0
        }

        if ($MaxIterations -gt 0 -and $Iteration -ge $MaxIterations) {
            Write-WatchdogLog "MaxIterations ($MaxIterations) reached without triggering shutdown; exiting cleanly." "INFO"
            exit 0
        }
    }
}
finally {
    if (-not $DryRun -and (Test-Path $PidFile)) {
        $cur = Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cur -eq "$PID") {
            Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
        }
    }
}
