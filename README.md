# PRISM — Packet Replay Intel & Scrim Metrics

Multi-team competitive tactical replay viewer, binary `.bin` telemetry parser, and scrim analytics platform for **Call of Duty: Mobile** (**Garena** & **Global**), supporting **Hardpoint**, **Search & Destroy**, and **Control**.

Instead of brittle screen scraping or OCR, **PRISM** parses native CODM `.bin` match replay files once on import, indexes normalized player/event analytics in **Supabase Postgres** under strict team-scoped **Row-Level Security**, and stores compact `.crep` motion streams in **Supabase Storage** for instant 2D replay playback.

---

## Features

### 1. Native `.bin` Binary Replay Parser (`@codm/replay-parser`)
- **Multi-format support** (`v55`–`v59` / `formatVersion = 5002`) for **Garena** (`com.garena.game.codm`) and **Global** (`com.activision.callofduty.shooter`).
- **Automatic room & mode classification**: separates **Custom Rooms (Scrims)**, **Ranked Matches**, and **Training Range** using header rule blocks, playlist tags (`200101` S&D, `201101` HP, `210001` Control, `400xxx` Ranked, `106101` Training), spectators, and bots.
- **Top-to-bottom telemetry extraction**:
  - `0xc1` / `0x9b` smoothed kinematic trajectories & facing yaw vectors
  - `0x06` per-hit weapon events (**Shots Hit**, **Headshot %**, **Weapon Damage**, **Weak-Target Escapes**)
  - `0x08` eliminations with killer/victim coordinates, held weapon/utility state (**No-Gun Deaths**), and distance
  - `0x15` / `0x3a` / `0x81` / `0x19` projectiles, utility trajectories, **Trophy System interceptions**, and Operator Skill / Scorestreak logs
  - `0x7c` Hardpoint active/rotating state & unlock lock countdown timers (`liveStartMs` / `unlockMs`)
  - `0xb5` & `0x10` Control zone captures (Zone A/B progress `0..3000`, capture rate `80/100/133/200`) and team lives (`30 -> 0`)
  - `0x3e` player loadout presets (primary weapon, attachments, secondary, lethal, tactical, perks)
- **Multi-POV merging (`mergePovReplays`)**: combine `.bin` files recorded from multiple teammates in the same match to reduce occlusion gaps.

### 2. Interactive 2D Replay Viewer (`@codm/maps` + `@codm/web`)
- **Calibrated competitive scrim map pool (13 maps)**: non-uniform `(sx, sy, angle)` affine matrices, **Local Image / Blueprint / Schematic / SVG Vector** layers, static pre-mapped point polygons/circles, and manual 2-point landmark + drag/scale/rotate/opacity calibration (`Takeoff`, `Summit`, `Hacienda`, `Combine`, `Tunisia`, `Arsenal`, `Firing Range`, `Coastal`, `Slums`, `Meltdown`, `Raid`, `Standoff`, `Crossroads Strike`).
- **Pre-match trim (`-0:03` → `0:00`)**: jumps past the ~23–31s lobby countdown straight to live `P1`/`R1`, with an optional toggle to inspect pre-match throws.
- **Smooth interpolation & camera controls**: 60fps interpolated movement (`0.25x`–`8x`), click-to-follow player focus mode, auto-follow gunfight toggle, zoom & pan, team color swap, and tactical telestrator drawing (`Undo` / `Clear` / persisted annotations).
- **Rich tactical overlays**: kill/death markers, utility landing icons (`Trophy`, `Smoke`, `Frag`, `EMP`, etc.) & spline paths, initial spawns, **Hardpoint Rotation Timeline**, **Map Control % & 3-Lane Curves**, **Ghost Match overlay**, and `?t=` share links.

### 3. Analytics, Scouting, Objectives & Playbook
- **Match Analysis & Debrief**:
  - **Lobby-normalized Match Rating (`1.00` = Lobby Avg)** excluding spawn kills (`<=5s`)
  - **Why You Died** breakdown (`Alone`, `Caught Sprinting`, `Mate Near Didn't Trade`, `On Objective`, `No-Gun Deaths`)
  - **Hardpoint Rotations** (1st/3rd arrival timing, **On-Hill vs Edge 8m vs Away**, **Spawn Relay BETA** flip attribution)
  - **S&D Analytics** (First Bloods, post-plant situations, clutches) & **Control Round / Zone Capture Ledger**
  - **5×5 Head-to-Head Matrix** & **Utility Direct / Pressure / Wasted Funnel**
- **Cross-Match Stats & Heatmaps (`Stats`)**: multi-match clustering for kills, deaths, and Hardpoint spawn probability pads, Weapon/Utility meta, **Zone Win Rate by Map**, and **Opponent Scouting** (`Opening 25s Routes` + `3-Line Game Plan`).
- **Objectives & Mental Tracking**: rolling 5-map personal objectives paired with daily mental check-ins (`Readiness × Match Rating` Pearson correlation).
- **Playbook & Callouts**: draw custom team strategies and save map callout pins.

---

## Tech Stack

- **Monorepo**: npm workspaces (`packages/*`, `apps/*`) — Node.js `>= 24.22.1`, TypeScript 7, Vitest
- **Backend (`@codm/server`)**: Fastify 5 (`http://127.0.0.1:3001`), `@fastify/multipart`, Zod, SQLite (`data/codm-analytics.db`)
- **Frontend (`@codm/web`)**: React 19, Vite 6 (`http://localhost:5173`), Tailwind CSS v4, Lucide icons, HTML5 Canvas 2D renderer

---

## Getting Started

### Prerequisites
- **Node.js `>= 24.22.1`** and **npm**
- Optional: **Android `adb`** in `PATH` (for USB device sync)
- Optional: **Python 3** (only needed for offline map matrix calibration helpers in `tools/maps/`)

### Installation & First Run

```bash
# 1. Install dependencies across all workspaces
npm install

# 2. Build shared workspace packages (@codm/maps, @codm/replay-parser, @codm/analytics)
npm run build

# 3. Start both backend API (127.0.0.1:3001) and web UI (localhost:5173)
npm run dev
```

Open **`http://localhost:5173`** in your browser.

### Useful Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Runs `@codm/server` (`:3001`) and `@codm/web` (`:5173`) concurrently |
| `npm run build` | Builds TypeScript project references and all workspaces |
| `npm run typecheck` | Type-checks all packages and apps |
| `npm test` | Runs Vitest unit and server integration tests across all workspaces |

### Optional Environment Variables (`@codm/server`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3001` | Fastify API listen port |
| `HOST` | `127.0.0.1` | Fastify API bind address |
| `CODM_DB_PATH` | `data/codm-analytics.db` | SQLite database file path |
| `CODM_DATA_DIR` | `data/` | Storage directory for imported raw `.bin` files & user map images |
| `CODM_SAMPLES_DIR` | `samples/raw_replays` | Local directory scanned by **Import Local Drive Samples** |

---

## How to Get & Import `.bin` Replay Files

### Where CODM Stores Replay Files on Android
CODM automatically records native match replays to your device storage under:

- **Garena CODM**:
  `Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/<your_uid>/`
- **Global CODM**:
  `Android/data/com.activision.callofduty.shooter/files/RecordFiles/HistoryFiles/<your_uid>/`

> On Android 11+, use **ZArchiver** (with Shizuku / SAF folder access) or USB **ADB** on PC to copy the `.bin` files out of `Android/data/...`.

### 4 Ways to Import into GAL

1. **Web UI Upload / Drag & Drop**:
   - Open `Matches` → click **Import Replays** → drag & drop `.bin` files (or click **Select .bin File(s)**), optionally assigning a Scrim series and region override (`Auto` detects Garena vs Global automatically).
2. **Android USB ADB Sync**:
   - Enable USB Debugging on your phone, connect via USB, select your CODM package (`com.garena.game.codm` or `com.activision.callofduty.shooter`) in `Import Replays`, and click **Sync from Android (USB)**.
3. **Local Folder Batch Import (`samples/raw_replays`)**:
   - Place `.bin` files inside `samples/raw_replays/` (or point `CODM_SAMPLES_DIR` / `POST /api/drive/import-local` `{ "dir": "C:\\path\\to\\bins" }` to any local folder) and click **Import Local Drive Samples** in `Import Replays`.
   - Duplicate files are automatically skipped via SHA-256 checksums.
4. **JSON Bundle Import / Export**:
   - Export and restore full libraries (Scrims, Replays, Multi-POV links, Calibrations, Annotations, Objectives, Strats, Callouts, Mental Logs) via **Export Bundle** / **Import Bundle**.

---

## Repository Structure

```text
.
├── apps/
│   ├── server/          # Fastify API, SQLite persistence, ADB/Drive sync, replay ingest
│   └── web/             # React + Vite + Tailwind frontend & 2D Canvas replay engine
├── packages/
│   ├── codm-replay-parser/  # Core v55–v59 binary protobuf/subpacket parser & POV merger
│   ├── codm-maps/           # Map registry, calibrated matrices, SVG/blueprint generators
│   └── codm-analytics/      # Hardpoint, S&D, Control, Gunfights, Rating, Utility, Scouting
├── docs/format/         # Binary replay specification (SPEC.md & codm-replay.ksy)
└── tools/               # Dev runner, map asset/matrix scripts, and RE inspection utilities
```

> Local `data/`, `samples/`, `*.bin`, and `*.db*` files are strictly gitignored in `.gitignore`.
