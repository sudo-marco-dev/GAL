# Project NER Deadman Watchdog

PowerShell 5.1 compatible idle / quota-hit shutdown deadman's switch for unattended Windows builds.

## Scripts

- `tools/watchdog/deadman-watchdog.ps1`
  - Parameters: `-WorkspacePath`, `-IdleTimeoutSeconds` (default `900`), `-PollIntervalSeconds` (default `30`), `-LogPath` (default `tools/watchdog/logs/watchdog.log`), `-HeartbeatFile` (default `tools/watchdog/logs/heartbeat.txt`), `-MaxIterations` (default `0` = infinite), `-DryRun`, `-CheckUserInput`.
  - Activity detection:
    1. `Get-CimInstance Win32_Process` inspecting active worker command lines (`node.exe`, `python.exe`, `adb.exe`, `pwsh.exe`/`powershell.exe`, `vitest`, `tsc`, `vite`, `tsx`, `rea-agents`, `inspect_replay`, `apps/server`, `apps/web`, workspace path), excluding self, ancestor chain, and persistent idle IDE/MCP hosts.
    2. Newest file `LastWriteTime` across `$WorkspacePath` (excluding `tools/watchdog/logs/`, `tools/watchdog/state/`, `.git/`, `node_modules/`).
    3. Optional `$HeartbeatFile` `LastWriteTime`.
    4. Optional Win32 `GetLastInputInfo` user input check (`-CheckUserInput`).
  - Self/ancestor & system process protection: walks `Win32_Process.ParentProcessId` from `$PID` to root, excludes critical Windows host processes, closes remaining user GUI apps (`CloseMainWindow()` + `Stop-Process -Force`), and runs `Stop-Computer -Force` (`shutdown.exe /s /f /t 0` fallback).

- `tools/watchdog/arm-watchdog.ps1`
  - Launches `deadman-watchdog.ps1` detached via `Start-Process -WindowStyle Hidden` and prints PID + log path. Supports `-IdleTimeoutSeconds`, `-PollIntervalSeconds`, `-CheckUserInput`, `-DryRun`, `-MaxIterations`.

- `tools/watchdog/watchdog-status.ps1`
  - Queries `Get-CimInstance Win32_Process` for running watchdog instances and tails `tools/watchdog/logs/watchdog.log`.

- `tools/watchdog/disarm-watchdog.ps1`
  - Stops running watchdog instances and aborts any pending shutdown (`shutdown.exe /a`).

## Usage

- **Safe dry-run verification:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/deadman-watchdog.ps1 -DryRun -IdleTimeoutSeconds 2 -PollIntervalSeconds 1 -MaxIterations 4
  ```
- **Arm detached watchdog:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/arm-watchdog.ps1 -IdleTimeoutSeconds 900 -CheckUserInput
  ```
- **Check status:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/watchdog-status.ps1
  ```
- **Disarm:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/disarm-watchdog.ps1
  ```
