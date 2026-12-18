<#
.SYNOPSIS
    Deadman's switch watchdog for unattended Project NER / Antigravity runs (PowerShell 5.1 compatible).

.DESCRIPTION
    Monitors BOTH workspace activity and Antigravity's live conversation/quota state:
      1. Antigravity main prompt & descendant subagent tree (conversation_summaries.db,
         conversations/<id>.db steps, brain/<id>/transcript.jsonl, and %APPDATA%/Antigravity/logs).
      2. Active worker processes (matching workspace OR descending from language_server*,
         excluding self, ancestor/descendant watchdog PIDs, and persistent idle MCP servers).
      3. Workspace file modification times (excluding watchdog logs/state, .git, node_modules).
      4. Optional heartbeat file mtime and optional Win32 GetLastInputInfo user input.

    Triggers safe force-close of non-system user GUI apps + Windows shutdown when:
      - Quota exhaustion is detected and all runs stay idle for -QuotaGraceSeconds, OR
      - The main prompt & all subagents finish and stay idle for -PromptFinishedGraceSeconds, OR
      - All monitored activity remains idle for fallback -IdleTimeoutSeconds.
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
    [string]$PythonExe = "",
    [string]$AppDataLogsDir = "",
    [int]$MaxIterations = 0,
    [switch]$DryRun,
    [switch]$CheckUserInput,
    [switch]$DisableAntigravityProbe
)

$ErrorActionPreference = "SilentlyContinue"

if ($IdleTimeoutSeconds -lt 1) { $IdleTimeoutSeconds = 1 }
if ($PromptFinishedGraceSeconds -lt 1) { $PromptFinishedGraceSeconds = 1 }
if ($QuotaGraceSeconds -lt 1) { $QuotaGraceSeconds = 1 }
if ($PollIntervalSeconds -lt 1) { $PollIntervalSeconds = 1 }
if ($ShutdownDelaySeconds -lt 0) { $ShutdownDelaySeconds = 0 }
if ($HumanInputGraceSeconds -lt 1) { $HumanInputGraceSeconds = 1 }

try {
    $WorkspacePath = [System.IO.Path]::GetFullPath($WorkspacePath)
} catch {}

if (-not $AntigravityDir) {
    $AntigravityDir = Join-Path $env:USERPROFILE ".gemini\antigravity"
}
if (-not $AppDataLogsDir) {
    $AppDataLogsDir = Join-Path $env:APPDATA "Antigravity\logs"
}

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
$ProbeScript = Join-Path $PSScriptRoot "antigravity_probe.py"

$RepoLogsDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "logs"))
$RepoStateDir = [System.IO.Path]::GetFullPath($StateDir)
$WsLogsDir = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath "tools\watchdog\logs"))
$WsStateDir = [System.IO.Path]::GetFullPath((Join-Path $WorkspacePath "tools\watchdog\state"))

function Resolve-PythonExecutable {
    param([string]$Requested)
    if ($Requested -and (Test-Path $Requested)) {
        return $Requested
    }
    $cmd = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
        return $cmd.Source
    }
    $fallbacks = @(
        (Join-Path $env:LOCALAPPDATA "Python\PythonCore-3.14-64\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python314\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python313\python.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe")
    )
    foreach ($f in $fallbacks) {
        if ($f -and (Test-Path $f)) { return $f }
    }
    return ""
}

$ResolvedPythonExe = Resolve-PythonExecutable -Requested $PythonExe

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
        [int]$RequiredSec,
        [string]$TriggerType,
        [string]$TriggerDetail,
        [string[]]$ActiveReasons,
        [string[]]$WouldCloseApps,
        [object]$Probe
    )
    $payload = [ordered]@{
        pid                        = $PID
        state                      = $State
        dryRun                     = [bool]$DryRun
        workspacePath              = $WorkspacePath
        antigravityDir             = $AntigravityDir
        targetConversationId       = if ($Probe -and $Probe.targetConversationId) { $Probe.targetConversationId } else { $TargetConversationId }
        targetTitle                = if ($Probe) { $Probe.targetTitle } else { $null }
        conversationStatus         = if ($Probe) { $Probe.rootStatus } else { $null }
        notFullyIdle               = if ($Probe) { $Probe.rootNotFullyIdle } else { $null }
        treeSize                   = if ($Probe) { $Probe.treeSize } else { 0 }
        quotaDetected              = if ($Probe) { [bool]$Probe.quotaDetected } else { $false }
        quotaEvidence              = if ($Probe) { $Probe.quotaEvidence } else { $null }
        promptFinished             = if ($Probe) { [bool]$Probe.promptFinished } else { $false }
        finishKind                 = if ($Probe) { $Probe.finishKind } else { $null }
        triggerType                = $TriggerType
        triggerDetail              = $TriggerDetail
        idleElapsedSec             = [math]::Round($IdleElapsedSec, 2)
        requiredSeconds            = $RequiredSec
        countdownRemainingSec      = [math]::Round([math]::Max(0.0, ($RequiredSec - $IdleElapsedSec)), 1)
        idleTimeoutSeconds         = $IdleTimeoutSeconds
        promptFinishedGraceSeconds = $PromptFinishedGraceSeconds
        quotaGraceSeconds          = $QuotaGraceSeconds
        pollIntervalSeconds        = $PollIntervalSeconds
        shutdownDelaySeconds       = $ShutdownDelaySeconds
        checkUserInput             = [bool]$CheckUserInput
        logPath                    = $ResolvedLogPath
        startedAt                  = $StartedAt.ToString("o")
        activeReasons              = $ActiveReasons
        wouldCloseApps             = $WouldCloseApps
        updatedAt                  = (Get-Date).ToString("o")
    }
    $payload | ConvertTo-Json -Depth 5 | Set-Content -Path $StatusFile -Encoding UTF8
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

function Get-DescendantPidSet {
    param(
        [int[]]$RootPids,
        [object[]]$AllCimProcesses
    )
    $childrenMap = @{}
    foreach ($p in $AllCimProcesses) {
        $ppid = [int]$p.ParentProcessId
        if (-not $childrenMap.ContainsKey($ppid)) {
            $childrenMap[$ppid] = New-Object 'System.Collections.Generic.List[int]'
        }
        $childrenMap[$ppid].Add([int]$p.ProcessId)
    }

    $set = New-Object 'System.Collections.Generic.HashSet[int]'
    $queue = New-Object 'System.Collections.Generic.Queue[int]'
    foreach ($rp in $RootPids) {
        $queue.Enqueue($rp)
    }
    while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue()
        if ($childrenMap.ContainsKey($cur)) {
            foreach ($ch in $childrenMap[$cur]) {
                if (-not $set.Contains($ch)) {
                    [void]$set.Add($ch)
                    $queue.Enqueue($ch)
                }
            }
        }
    }
    return $set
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
        "antigravity_probe.py",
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

    $lsRootPids = @($AllCimProcesses | Where-Object { $_.Name -like "language_server*" } | ForEach-Object { [int]$_.ProcessId })
    $lsDescendants = if ($lsRootPids.Count -gt 0) {
        Get-DescendantPidSet -RootPids $lsRootPids -AllCimProcesses $AllCimProcesses
    } else {
        New-Object 'System.Collections.Generic.HashSet[int]'
    }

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
        $isAgentShellChild = $lsDescendants.Contains($procId)

        if ($matchesWorkspace -or $matchesProjectTools -or $isAgentShellChild) {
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

    $skipDirs = @(".git", "node_modules", "dist", "dist-types", ".vite")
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

function Invoke-AntigravityProbe {
    param([double]$WindowSec)
    if ($DisableAntigravityProbe -or -not $ResolvedPythonExe -or -not (Test-Path $ProbeScript)) {
        return $null
    }
    try {
        $raw = & $ResolvedPythonExe $ProbeScript `
            --antigravity-dir $AntigravityDir `
            --workspace $WorkspacePath `
            --target-id $TargetConversationId `
            --window-sec ([math]::Round($WindowSec, 1)) `
            --appdata-logs-dir $AppDataLogsDir 2>$null
        if (-not $raw) { return $null }
        $jsonText = ($raw -join "`n")
        return ($jsonText | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Get-FilteredGuiApps {
    param(
        [System.Collections.Generic.HashSet[int]]$ExcludedPids
    )
    $criticalSystemProcs = @(
        "explorer", "dwm", "csrss", "wininit", "winlogon",
        "services", "lsass", "smss", "svchost", "System",
        "Idle", "conhost", "StartMenuExperienceHost",
        "ShellExperienceHost", "SearchHost"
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
$ActivityWindowSec = [math]::Max(15, ($PollIntervalSeconds * 2))
$ProbeWindowSec = [math]::Min(60, [math]::Max(15, $PollIntervalSeconds))
$PrevProbeFingerprint = $null

Write-WatchdogLog "Watchdog started (PID=$PID, DryRun=$DryRun, TargetConversationId='$TargetConversationId', WorkspacePath='$WorkspacePath', PromptFinishedGraceSeconds=$PromptFinishedGraceSeconds, QuotaGraceSeconds=$QuotaGraceSeconds, IdleTimeoutSeconds=$IdleTimeoutSeconds, PollIntervalSeconds=$PollIntervalSeconds, ShutdownDelaySeconds=$ShutdownDelaySeconds, CheckUserInput=$CheckUserInput, PythonExe='$ResolvedPythonExe')" "INFO"
Write-StatusSnapshot -State "monitoring" -StartedAt $StartedAt -IdleElapsedSec 0 -RequiredSec $IdleTimeoutSeconds -TriggerType "none" -TriggerDetail "Watchdog initialized" -ActiveReasons @("startup") -WouldCloseApps @() -Probe $null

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

        # 1. Query Antigravity conversation tree, completion, and quota state
        $probe = Invoke-AntigravityProbe -WindowSec $ProbeWindowSec
        if ($probe -and $probe.ok) {
            if ($probe.anyRunning) {
                $activeIds = if ($probe.activeConversationIds) { ($probe.activeConversationIds -join ",") } else { $probe.targetConversationId }
                $activeReasons.Add("antigravity_running:$activeIds")
            }
            if ($probe.recentAntigravityActivity) {
                $activeReasons.Add("antigravity_recent:$($probe.recentActivityAgeSec)s")
            }
            if ($null -ne $PrevProbeFingerprint -and $probe.fingerprint -ne $PrevProbeFingerprint) {
                $activeReasons.Add("antigravity_state_changed")
            }
            $PrevProbeFingerprint = $probe.fingerprint
        }

        # 2. Inspect processes via Get-CimInstance Win32_Process (excluding self, ancestors, and watchdog children)
        $allCimProcs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
        $ancestorPids = Get-AncestorPidSet -StartPid $PID -AllCimProcesses $allCimProcs
        $childPids = Get-DescendantPidSet -RootPids @($PID) -AllCimProcesses $allCimProcs
        $excludedPids = New-Object 'System.Collections.Generic.HashSet[int]'
        foreach ($x in $ancestorPids) { [void]$excludedPids.Add($x) }
        foreach ($x in $childPids) { [void]$excludedPids.Add($x) }

        $activeWorkers = @(Get-ActiveWorkerProcesses -AllCimProcesses $allCimProcs -ExcludedPids $excludedPids)
        foreach ($w in $activeWorkers) {
            $activeReasons.Add("worker:$w")
        }

        # 3. Check newest LastWriteTime across workspace files
        $newestWsUtc = Get-NewestWorkspaceWriteUtc
        if ($newestWsUtc -gt [datetime]::MinValue) {
            $wsAgeSec = ($nowUtc - $newestWsUtc).TotalSeconds
            if ($wsAgeSec -le $ActivityWindowSec) {
                $activeReasons.Add(("workspace_mtime:{0:N1}s" -f [math]::Max(0.0, $wsAgeSec)))
            }
        }

        # 4. Check optional HeartbeatFile mtime
        if ($ResolvedHeartbeatFile -and (Test-Path $ResolvedHeartbeatFile)) {
            $hbUtc = [System.IO.File]::GetLastWriteTimeUtc($ResolvedHeartbeatFile)
            $hbAgeSec = ($nowUtc - $hbUtc).TotalSeconds
            if ($hbAgeSec -le $ActivityWindowSec) {
                $activeReasons.Add(("heartbeat_mtime:{0:N1}s" -f [math]::Max(0.0, $hbAgeSec)))
            }
        }

        # 5. Optional Win32 GetLastInputInfo user input check
        if ($CheckUserInput) {
            $userIdleSec = [WatchdogUserInput]::GetIdleSeconds()
            if ($userIdleSec -lt $HumanInputGraceSeconds) {
                $activeReasons.Add(("user_input:{0:N1}s" -f $userIdleSec))
            }
        }

        # Determine active shutdown trigger & required confirmation grace window
        $triggerType = "idle_timeout"
        $requiredSec = $IdleTimeoutSeconds
        $triggerDetail = "Workspace, Antigravity, and workers idle"

        if ($probe -and $probe.ok) {
            if ($probe.quotaDetected) {
                $triggerType = "quota_exhausted"
                $requiredSec = $QuotaGraceSeconds
                $triggerDetail = "Quota exhausted: $($probe.quotaEvidence)"
            } elseif ($probe.promptFinished) {
                $triggerType = "main_prompt_finished"
                if ($probe.finishKind -in @("goal_complete", "goal_cancelled")) {
                    $requiredSec = $PromptFinishedGraceSeconds
                } else {
                    $requiredSec = [math]::Max($PromptFinishedGraceSeconds, 180)
                }
                $triggerDetail = "Main prompt finished ($($probe.finishKind))"
            }
        }

        if ($activeReasons.Count -gt 0) {
            $IdleStopwatch.Restart()
            $idleElapsedSec = 0.0
            $currentState = "active"
        } else {
            $idleElapsedSec = $IdleStopwatch.Elapsed.TotalSeconds
            $currentState = "countdown_$triggerType"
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

        Write-WatchdogLog "Poll #$Iteration | state=$currentState | trigger=$triggerType ($idleRounded/${requiredSec}s) | activeReasons=[$reasonsSummary] | wouldCloseApps=$($guiAppLabels.Count)" "INFO"
        Write-StatusSnapshot -State $currentState -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -RequiredSec $requiredSec -TriggerType $triggerType -TriggerDetail $triggerDetail -ActiveReasons $activeReasons.ToArray() -WouldCloseApps $guiAppLabels -Probe $probe

        if ($activeReasons.Count -eq 0 -and $idleElapsedSec -ge $requiredSec) {
            $shutdownComment = "Project NER Deadman Watchdog: $triggerDetail"
            $shutdownCmd = "shutdown.exe /s /f /t $ShutdownDelaySeconds /c `"$shutdownComment`""

            if ($DryRun) {
                Write-WatchdogLog "[DRY-RUN] SHUTDOWN TRIGGERED ($triggerType): $triggerDetail. Would force-close $($guiApps.Count) GUI app(s): [$appsSummary] and run: $shutdownCmd" "WARN"
                Write-StatusSnapshot -State "dryrun_triggered" -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -RequiredSec $requiredSec -TriggerType $triggerType -TriggerDetail $triggerDetail -ActiveReasons @() -WouldCloseApps $guiAppLabels -Probe $probe
                exit 0
            }

            Write-WatchdogLog "SHUTDOWN TRIGGERED ($triggerType | $idleRounded s >= $requiredSec s): $triggerDetail. Closing $($guiApps.Count) GUI app(s) and shutting down Windows." "WARN"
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

            Write-StatusSnapshot -State "shutting_down" -StartedAt $StartedAt -IdleElapsedSec $idleElapsedSec -RequiredSec $requiredSec -TriggerType $triggerType -TriggerDetail $triggerDetail -ActiveReasons @() -WouldCloseApps $guiAppLabels -Probe $probe
            if (Test-Path $PidFile) {
                Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
            }

            Write-WatchdogLog "Executing: $shutdownCmd" "WARN"
            & shutdown.exe /s /f /t $ShutdownDelaySeconds /c $shutdownComment
            if ($LASTEXITCODE -ne 0) {
                Write-WatchdogLog "shutdown.exe exited with $LASTEXITCODE; falling back to Stop-Computer -Force" "WARN"
                Stop-Computer -Force -ErrorAction SilentlyContinue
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
