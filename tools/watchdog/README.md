# Project NER Deadman Watchdog

PowerShell 5.1 + Python 3 read-only watchdog for unattended Project NER / Antigravity runs on Windows.

It monitors **both**:
1. **Main Prompt Completion (`main_prompt_finished`)** — checks Antigravity's `conversation_summaries.db` (`status`, `not_fully_idle`) across the target main conversation **and all non-killed subagent/teamwork descendants**, plus `brain/<id>/.system_generated/logs/transcript.jsonl` (`<!-- GOAL_COMPLETE -->` / completed planner response). Once the entire conversation tree is `CASCADE_RUN_STATUS_IDLE` with `not_fully_idle = 0` and zero active workers/user input for `-PromptFinishedGraceSeconds` (default `120s` for `GOAL_COMPLETE`, `180s` for standard idle completion), it shuts down Windows.
2. **Quota Exhaustion (`quota_exhausted`)** — inspects `conversations/<id>.db` (`step_type = 17` error payloads / `error_details`), `transcript.jsonl` (`ERROR_MESSAGE`), and recent `%APPDATA%\Antigravity\logs\*` entries for `RESOURCE_EXHAUSTED` / HTTP `429` / rate-limit / quota exhaustion errors. Once detected and the conversation tree has settled with zero active workers/user input for `-QuotaGraceSeconds` (default `90s`), it shuts down Windows.
3. **General Idle Fallback (`idle_timeout`)** — monitors active agent child shells descending from `language_server*` (excluding persistent idle MCP hosts), workspace file writes, optional `heartbeat.txt`, and optional Win32 `GetLastInputInfo` user input (`-CheckUserInput`).

On shutdown trigger, it gracefully closes non-system GUI windows (`CloseMainWindow()` + `Stop-Process -Force` fallback) and runs `shutdown.exe /s /f /t 15` (with `Stop-Computer -Force` fallback).

## Scripts & Tests

- `tools/watchdog/antigravity_probe.py` — read-only Python SQLite/transcript/log probe returning JSON state.
- `tools/watchdog/test_antigravity_probe.py` — unit tests covering running parent, running descendant subagent, `GOAL_COMPLETE`, quota 429/`RESOURCE_EXHAUSTED`, recovered transient errors, and `appdata` log fallback.
- `tools/watchdog/deadman-watchdog.ps1` — main loop (`-TargetConversationId`, `-PromptFinishedGraceSeconds`, `-QuotaGraceSeconds`, `-IdleTimeoutSeconds`, `-PollIntervalSeconds`, `-ShutdownDelaySeconds`, `-CheckUserInput`, `-DryRun`, `-MaxIterations`).
- `tools/watchdog/arm-watchdog.ps1` — launches `deadman-watchdog.ps1` detached via Windows Scheduled Task `ProjectNER-DeadmanWatchdog`.
- `tools/watchdog/watchdog-status.ps1` — prints process, Scheduled Task, `state/status.json`, and recent log lines.
- `tools/watchdog/disarm-watchdog.ps1` — stops the watchdog, removes the Scheduled Task, and runs `shutdown.exe /a`.

## Usage

- **Run unit tests:**
  ```powershell
  python -m unittest discover -s tools/watchdog -p "test_*.py" -v
  ```
- **Safe dry-run verification against live Antigravity:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/deadman-watchdog.ps1 -DryRun -PollIntervalSeconds 3 -MaxIterations 2
  ```
- **Arm detached watchdog (recommended overnight settings):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/arm-watchdog.ps1 -TargetConversationId "auto" -PromptFinishedGraceSeconds 120 -QuotaGraceSeconds 90 -IdleTimeoutSeconds 900 -PollIntervalSeconds 30 -ShutdownDelaySeconds 15 -CheckUserInput
  ```
- **Check live status:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/watchdog-status.ps1
  ```
- **Disarm / cancel pending shutdown:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File tools/watchdog/disarm-watchdog.ps1
  ```
