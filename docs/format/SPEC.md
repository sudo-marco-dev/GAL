# Call of Duty: Mobile (CODM) `.bin` Replay Format Specification (Clean-Room)

> **Clean-Room & Passive Offline Boundary**: This specification is derived exclusively via passive, offline binary inspection of copied `.bin` replay files. It uses zero runtime instrumentation (no Frida, debuggers, or memory dumps), zero client tampering, and zero reference to third-party proprietary decoders.

---

## 1. Outer Container Framing

All multi-byte integers and IEEE-754 floats are **little-endian (`LE`)** unless explicitly stated otherwise (Protobuf varints are standard base-128 little-endian).

| Byte Range | Type | Name | Description / Validation |
|---|---|---|---|
| `0x00 .. 0x04` | `uint32le` | `headerLen` (`hlen`) | Byte length of the uncompressed Protobuf header. Reject with `ReplayDecodeError` if `hlen < 16` or `4 + hlen > buffer.byteLength - 8`. |
| `0x04 .. 0x04 + hlen` | `bytes[hlen]` | `headerProto` | Uncompressed, unencrypted Protobuf wire-format match metadata message. |
| `0x04 + hlen .. len - 8` | `Chunk[]` | `chunkStream` | Sequence of framed telemetry chunks ending at exact offset `buffer.byteLength - 8`. |
| `len - 8 .. len - 4` | `uint32le` / `int32le` | `footerWord` | Opaque 32-bit trailer word. Observed as `0x00000000` in 7 of 8 Garena samples and `4294932685` (`-34611` / `0xffff78cd`) in `269549600__10557760381839915730__2026-12-15_13--23__59.bin`. **Parsers MUST NOT assert `footerWord === 0`.** |
| `len - 4 .. len` | `float32le` | `finalTimestampSec` | Final stream elapsed time in seconds. Satisfies `finalTimestampSec >= lastChunk.timestampSec - 1e-3`. Match duration is `Math.round(Math.max(finalTimestampSec, lastChunk?.timestampSec ?? 0) * 1000)` ms. |

### 1.1 Chunk Frame Layout

Each chunk inside `chunkStream` has a 12-byte header followed by `payloadLen` bytes:

| Offset | Type | Name | Notes |
|---|---|---|---|
| `+0x00` | `int32le` | `chunkIndex` | `-1` for the initial bootstrap chunk; `>= 0` thereafter. |
| `+0x04` | `float32le` | `timestampSec` | Stream elapsed time in seconds (`0.0` at bootstrap up to `finalTimestampSec`). |
| `+0x08` | `uint32le` | `payloadLen` | Byte length of `payload`. |
| `+0x0c` | `bytes[payloadLen]` | `payload` | Raw packet or packed subpacket batch (`0x2a`, `0xc5`, `0xad`). |

**Boundary Invariant**: `offset` MUST land on `buffer.byteLength - 8` at end-of-stream. Any overrun or truncated chunk MUST raise `ReplayDecodeError`.

---

## 2. Protobuf Header Schema (`0x04 .. 0x04 + hlen`)

The header is a standard Protobuf wire-format message (wire types `0` varint, `2` length-delimited):

### 2.1 Top-Level Fields
- **`f1` (submessage)**: Build / container version metadata:
  - `f1.1` (`varint`): `formatVersion` (observed: `5002` across all 8 Garena samples). Decoders should parameterize supported versions (`[5002]` by default) for forward compatibility with Global/newer builds.
  - `f1.3` (`varint`): Observed `0`.
  - `f1.5` (`varint`): Observed `0`.
- **`f2` (submessage)**: Match metadata & roster:
  - `f2.7` (`varint`): Scene / Map ID (e.g., `268500997`, `269549592`, `269549600`, `269549652`, `269549687`, `271712512`).
  - `f2.12` (`varint` uint64): Lobby host / local recorder UID.
  - `f2.13` (`varint`): Sync rate / tick configuration (`7500`).
  - `f2.19` (`varint` uint64): 64-bit Match Session ID.
  - `f2.23` (`string`): Voice server URI (e.g., `udp://sg.voice.gcloudcs.com:8700`). Used to infer region (`sg.voice.gcloudcs.com` / Garena endpoints -> `"garena"`; Activision/Global endpoints -> `"global"`).
  - `f2.28` (`varint`): Mode enum (`3` = Hardpoint or Training, `5` = Search & Destroy; Control configurable via mode registry).
  - `f2.30` (`varint` uint64): Match start timestamp (Unix epoch milliseconds).
  - `f2.32` (`submessage`): Mode rules:
    - `f2.32.1` (`varint`): `timeLimitSec` (e.g., `120` in S&D, `600` in Hardpoint).
    - `f2.32.2` (`varint`): `scoreLimit` (e.g., `9` in S&D, `250` in Hardpoint).
  - `f2.42` (`varint`): Playlist / Mode tag (`200101` = S&D, `201101` = Hardpoint, `106101` = Training / Practice Range).
  - `f2.6` (`repeated submessage`): Roster entries (players + spectators):
    - `6.1` (`varint` uint64): Player UID.
    - `6.2` (`varint`): Initial Team ID (`1` = Team 1, `2` = Team 2, `3` = Spectator/Caster). Internally normalized to 0-indexed `0 | 1` for combat teams, with `isSpectator: true` for team `3`.
    - `6.3` (`varint`): Team slot index (`0..4`).
    - `6.6` (`submessage`): Player profile:
      - `6.6.2` (`string`): UTF-8 In-Game Name (IGN; may contain NBSP `\u00a0`).
      - `6.6.20` (`string`): Clan tag / name.
      - `6.6.29` (`string`): ASCII UID string.
      - `6.6.35` / `6.6.36`: Network metadata.
      - `6.6.121` (`string`): Device OS string (e.g., Android version string when present).

### 2.2 Garena vs. Global Regional Notes
- **Garena (`com.garena.game.codm`)**: Verified across all 8 `.bin` replays with `formatVersion = 5002` and `f2.23` voice URI `udp://sg.voice.gcloudcs.com:8700`.
- **Global (`com.activision.callofduty.shooter`)**: Shares the same core container/protobuf architecture when recorded under the same engine branch, parameterized by decoder `region` (`"garena"` | `"global"`), voice-server heuristics, and configurable `formatVersions`.

---

## 3. Payload Batch Unpacking (`0x2a`, `0xc5`, `0xad`)

Chunk payloads frequently pack multiple subpackets recursively:

```
unpackSubpackets(pkt):
  if pkt.length >= 2 and (pkt[0] == 0x2a or pkt[0] == 0xc5):
    count = pkt[1]
    off = 2
    slices = []
    for i in 0 .. count - 1:
      if off + 2 > pkt.length: return [pkt]
      subLen = uint16le(pkt, off)
      off += 2
      if off + subLen > pkt.length: return [pkt]
      slices.append(pkt[off .. off + subLen])
      off += subLen
    if off != pkt.length:
      return [pkt]   // boundary invariant failed -> treat as atomic
    result = []
    for s in slices:
      result.extend(unpackSubpackets(s))
    return result
  else if pkt.length >= 3 and pkt[0] == 0xad:
    subLen = uint16le(pkt, 1)
    if 3 + subLen == pkt.length:
      return unpackSubpackets(pkt[3 ..])
    return [pkt]
  else:
    return [pkt]
```

**Boundary Invariant**: A packet is treated as a batch **only** when every slice fits inside `pkt.length` and `off === pkt.length` exactly after reading `count` slices.

---

## 4. Coordinate System & Units

- World coordinates `(x, y, z)` are signed 32-bit integers (`int32le`) in **centimeters**:
  - `x`: East / West horizontal axis (`xMeters = x / 100`)
  - `y`: Vertical elevation (`yMeters = y / 100`)
  - `z`: North / South horizontal axis (`zMeters = z / 100`)
- The 2D tactical map plane is **`(x, z)`** with `+x = East` and `+z = North`.
- When projecting world `(x, z)` onto 2D SVG/Canvas/image coordinates (`+px = Right`, `+py = Down`), negate `z` (`reflectZ = true` by default) so North-up maps render without mirroring.
- Quantized yaw (`uint8` at `0xc1[18]`): `yawDeg = (yawByte * 360) / 256`.

---

## 5. Core Subpacket Opcodes & Entity Binding

### 5.1 Player Entity Binding (`0x04`, `0xdb`, `f2.6`)

- **`0x04` (Entity Spawn / Name Binding)**:
  - `sub[1..5]` (`uint32le`): `eid` (humans typically `10000..10015`; bots `>= 20000`).
  - `sub[5]` (`uint8`): `team` (`1`, `2`, or `3`).
  - `sub[6..]` (`null-terminated UTF-8`): Player IGN.
- **`0xdb` (Entity UID / Live Side Binding)**:
  - `sub[1..5]` (`uint32le`): `eid`.
  - `sub[5..9]` (`uint32le`): Session/slot word.
  - `sub[9]` (`uint8`): **Live** current side (`1` or `2`). In S&D, this value swaps after halftime!
  - `sub[10..]` (`null-terminated ASCII`): Player UID string (zero-padded).
  - **CRITICAL**: `0xdb` MUST be used solely for `eid -> uid` binding and **MUST NOT** overwrite the player's initial match `TeamId` from `f2.6` / `0x04`.
- **Local POV Omission & Binding Priority**:
  The local player who generates `0x0e` property delta packets is omitted from `0x04` (still appears in `0xdb` in multiplayer, or only in `f2.6` in Training Range where their `eid` is the unmatched active `10000..10015` entity emitting `0xc1`/`0x9b`/`0x08`). Resolution order:
  1. Exact `0xdb` `eid -> uid` match against `f2.6` roster (preserving `f2.6` initial `team`).
  2. Exact `0x04` `(team, normalizedIgn)` match against `f2.6` roster (normalizing NBSP `\u00a0` and surrounding whitespace).
  3. Remaining unmatched active entity ID (`10000..10015`) with `0x0e` / `0xc1` / `0x9b` activity -> remaining unmatched active `f2.6` player (`team in (1, 2)`).
  4. Bots (`eid >= 20000`) -> synthetic bot `PlayerInfo` (`isBot: true`).

### 5.2 Position & Combat Telemetry (`0xc1`, `0x9b`, `0x06`, `0x08`, `0xc3`)

- **`0xc1` (`len === 41`, Entity Kinematics Keyframe)**:
  - `1..5` (`uint32le`): `eid`
  - `5..9`, `9..13`, `13..17` (`int32le`): `x, y, z` (cm)
  - `17` (`int8`): `pitch`
  - `18` (`uint8`): `yawByte` (`yawDeg = yawByte * 360 / 256`)
  - `20..22` (`int16le`): `vx` (cm/s)
  - `24..26` (`int16le`): `vz` (cm/s)
  - `27..31` (`uint32le`): `matchClockMs`
  - `37..41` (`uint32le`): `serverTick`
- **`0x9b` (`len === 32`, Movement Anchor)**:
  - `1..5` (`uint32le`): `eid`
  - `13..17`, `17..21`, `21..25` (`int32le`): `x, y, z` (cm). Primary high-frequency movement anchor for the local POV player (who emits fewer `0xc1` packets) as well as remote players.
- **`0x06` (`len >= 45`, Weapon Hit / Impact)**:
  - `1..5` (`uint32le`): `attackerEid`
  - `5..9` (`uint32le`): `targetEid`
  - `11..23` (`int32le x, y, z`): Attacker position (cm)
  - `23..35` (`int32le x, y, z`): Target position (cm)
  - `41..45` (`uint32le`): `weaponId`
- **`0x08` (`len >= 30`, observed `103`, Kill Event)**:
  - `1..5` (`uint32le`): `killerEid`
  - `5..9` (`uint32le`): `victimEid`
  - `9..13` (`uint32le`): `weaponId`
  - `18..30` (`int32le x, y, z`): Kill position (cm) — verified in meters across all 8 `.bin` samples (`@ 18, 22, 26`)
  - *Cross-check*: Total `0x08` events match the sum of `0x0f`/`0x0e` death counter `0x0102` 100% across all 8 verified `.bin` files (`114, 386, 353, 343, 374, 425, 468, 944`).
- **Warning on `0xc3` (`flag = 0x80` & delta flags)**:
  - `0xc3` uses variable-length per-entity bitmask records rather than fixed-stride 24-bit blocks. Parsers **MUST NOT** decode `0xc3(0x80)` with a fixed stride; rely on the exact `int32le` streams (`0xc1` + `0x9b` + `0x06` + `0x08`).

### 5.3 Property Deltas (`0x0f`, `0x0e`, `0x10`)

- **`0x0f` (Entity Property Deltas)**: `eid = uint32le @ 1`, `cnt = uint16le @ 5`, followed by `cnt` pairs of `(propId: uint16le, val: uint32le)` starting at byte `7`.
- **`0x0e` (Local POV Entity Property Deltas)**: `cnt = uint16le @ 1`, followed by `cnt` pairs of `(propId: uint16le, val: uint32le)` starting at byte `3` (attributed to resolved local POV `eid`).
- **Entity Property IDs (`0x0f` / `0x0e`)**:
  - `0x0101`: Kills
  - `0x0102`: Deaths
  - `0x0103`: Live equipped weapon / item ID (`uint32`; primaries, secondaries, melees `1120xxxx`, lethals `4010xxxx`, tacticals `4020xxxx`, operators `4040xxxx`/`60xxxxxx`)
  - `0x0104`: Score
  - `0x0120`: Score increment / life-score event (`50, 100, 150, 200, 300`; **NOT** player HP)
  - `0x0123`: Assists
  - `0x0124`: Objective ticks / captures
  - `0x0129`: Damage dealt (fixed-point x100; `damageHp = val / 100`)
  - `0x012c`: Current life scorestreak points (resets to `0` on death)
  - `0x013a`: Perk / operator ability ID
  - `0x013c`: Equipped weapon instance entity ID (`oid`)
  - `0x0140`: Active readied tactical/lethal item ID (`0` when holstered or thrown)
  - `0x0141`: Active readied tactical/lethal entity ID (`oid`)
  - `0x0151`: Action/stance toggle (`0` or `1`)
  - `0x016d`: Weapon blueprint / camo ID
  - `0x017c`: Operator skin ID
  - `0x019d`: Last death match-clock timestamp (ms)
  - `0x01af`: Last kill match-clock timestamp (ms)
  - `0x01d4`: Last spawn match-clock timestamp (ms; reliable respawn trigger across `0x0f` and `0x0e`)
  - `0x01d6`: Alive / spawned flag (`1`)
  - `0x01f6`: Life / respawn counter (`1, 2, 3...`)
- **`0x10` (Match Global Property Deltas)**: `cnt = uint16le @ 1`, followed by `cnt` pairs of `(propId: uint16le, val: uint32le)` starting at byte `3`:
  - `0x0100`: `timeLimitSec`
  - `0x0101`: `roundTimerSec` (remaining round/match timer in seconds)
  - `0x0102`: `lastKillerEid`
  - `0x0103`: `lastVictimEid`
  - `0x0104`: `bombCarrierEid` (S&D; `0` = dropped/planted/none)
  - `0x010d`: `scoreLimit` (`9` in S&D, `250` in Hardpoint)
  - `0x010e`: `team1Score`
  - `0x010f`: `team2Score`
  - `0x0149`: `team1Kills`
  - `0x014a`: `team2Kills`

### 5.4 Hardpoint Hill State (`0x7c`, `len >= 15`)

| Offset | Type | Name | Values |
|---|---|---|---|
| `1` | `uint8` | `hillIndex` | `0` = P1, `1` = P2, `2` = P3, `3` = P4, `255` = pre-match |
| `2..6` | `uint32le` | `matchClockMs` | Match clock remaining (ms) |
| `6` | `uint8` | `controlState` | `0` = Neutral, `1` = Team 2 (`0x010f` / normalized team `1`), `2` = Team 1 (`0x010e` / normalized team `0`), `3` = Contested, `255` (`0xff`) = Pre-match/Locked |
| `7..11` | `uint32le` | `hillTimeRemainingMs` | Rotation timer (e.g., `60000` ms) |
| `11..15` | `uint32le` | `unlockCountdownMs` | Pre-unlock countdown (e.g., `8000` ms -> `0`) |

- Transitions on `(hillIndex, controlState)` emit `hill_change` events and segment `P1..P4` rotation rounds.
- Empirical hill centroids for `P1..P4` are computed as the median `(x, z)` of players belonging to the holding team (`controlState in (1, 2)`) while `hillIndex < 255`.

### 5.5 Search & Destroy (S&D) State Machine (`0x10` + `0x7b` + `0x08`)

- **Round Start**: `0x10` prop `0x0101` (`roundTimerSec`) jumps upward (`val > prevTimer + 10`, e.g., `0 -> 120`).
- **Bomb Pickup / Drop**: `0x10` prop `0x0104` changes between `0` and `carrierEid`, directly revealing `atkTeam` for that round.
- **Bomb Plant**: `0x10` prop `0x0101` jumps to `45` from `prevTimer > 45` while `0x0104` transitions `carrierEid -> 0` (emitting `bomb_plant` at the carrier's latest `(x, z)` position).
- **Round Summary Marker (`0x7b`)**: `count = sub[1]` (`uint8`), followed by `count * uint32le` frame/summary tokens emitted at round completion.
- **Round End & Outcome Inference**: `0x10` props `0x010e` (Team 1 score) or `0x010f` (Team 2 score) strictly increment (`newScore > prevScore`, ignoring duplicate halftime/reconnect re-emissions) or `0x7b` fires:
  - `"Bomb Detonated"`: bomb was planted and attacker wins `>= 35000ms` (`35s`) post-plant.
  - `"Elimination"`: bomb was NOT planted and losing team is eliminated, OR bomb was planted and attacker wins `< 35000ms` post-plant.
  - `"Bomb Defused"`: bomb was planted and defender wins with at least one attacker alive (or defuse timing `< 45s` without attacker elimination).
  - `"Time"`: round timer expires without plant.
- **Halftime Side Swap**: Computed from `scoreLimit - 1` (`8` when `scoreLimit === 9`, `4` when `scoreLimit === 5`, i.e., `roundsPlayed >= scoreLimit - 1` when `scoreLimit > 1`), and cross-checked per round against `0x10` `0x0104` (`bombCarrierEid`) team when present.

### 5.6 Utility Projectiles, Guided Scorestreaks & Player Loadouts (`0x15`, `0x19`, `0x3a`, `0x81`, `0x3e`)

- **`0x15` (`len >= 25`, Utility / Projectile / Drone Spawn)**:
  - `1..5` (`uint32le`): `oid` (object entity ID, typically `~800,000+`)
  - `5..9` (`uint32le`): `itemId` (`40101xxx` Frag ~5.02s fuse, `40102xxx` Sticky/Thermite ~3.5-4.0s, `40202xxx` Smoke ~1.0-1.4s + cloud, `40203xxx` Flash/Concussion ~2.01s, `40207xxx` Deployed Tactical/Trophy, `60000006` Hunter Killer Drone, `60130003` Guided Scorestreak)
  - `9..13` (`uint32le`): `ownerEid`
  - `13..25` (`int32le x, y, z`): Launch / deploy coordinates (cm)
- **`0x19` (`len >= 41`, Utility Detonation / Smoke Cloud / End)**:
  - `1..5` (`uint32le`): `oid`
  - `5..9` (`uint32le`): `itemId`
  - `25..37` (`int32le x, y, z`): Detonation / cloud coordinates in **`1/256 cm`** (`meters = val / 25600`)
  - `41..45` (`uint32le`, when `len >= 45`): `(word >>> 16)` encodes `ownerEid`
- **`0x3a` (`len >= 25`, Deployed Tactical / Surface Tick)**:
  - `1..5` (`uint32le`): `oid`
  - `9..21` (`int32le x, y, z`): Surface resting / deployed anchor coordinates in **`1/256 cm`** (`meters = val / 25600`)
- **`0x81` (`len >= 35`, Guided Scorestreak 3D Trajectory)**:
  - `1..5` (`uint32le`): `oid`
  - `5..9` (`uint32le`): `ownerEid`
  - `9..21` (`int32le x, y, z`): Flight coordinates (cm)
  - `33..37` (`uint32le`, when `len >= 37`): Optional locked target `eid`
- **`0x3e` (`len >= 180`, Player Loadout Preset Definition)**:
  - `1..5` (`uint32le`): `eid`
  - `6` (`uint8`): `slotIndex`
  - `8..40` (`null-terminated UTF-8`): Loadout preset name
  - Embedded `uint32le` item IDs at verified byte offsets: Primary `@ 42`, 5 Gunsmith attachments `@ 50, 54, 58, 62, 66`, Secondary `@ 86` / `110`, Lethal `@ 136`, Tactical `@ 149`, Perks `@ 162, 167, 172`.

---

## 6. Verified Garena `.bin` Sample Corpus (8 Files)

| File | Map ID | Mode | Score | Kills | Duration | Players (+Spec) | Bounds `(X, Z)` m | Notes |
|---|---|---|---|---|---|---|---|---|
| `268500997__10557760381970539514__2026-12-15_13--56__59.bin` | `268500997` | S&D (`5`, `200101`) | `9 - 6` | `114` | `959.8s` | `10 (+2)` | `X=[-40.5, 52.0], Z=[-68.4, 42.6]` | `scoreLimit=9`, halftime swap after R8 |
| `269549592__10557637236754431893__2026-12-15_14--18__59.bin` | `269549592` | Hardpoint (`3`, `201101`) | `250 - 153` | `386` | `756.0s` | `10` | `X=[-52.2, 33.9], Z=[-109.3, 12.5]` | |
| `269549592__10557760381787023912__2026-12-15_13--09__59.bin` | `269549592` | Hardpoint (`3`, `201101`) | `154 - 250` | `353` | `712.1s` | `10 (+1)` | `X=[-51.9, 33.8], Z=[-110.4, 12.4]` | |
| `269549600__10557637236809944956__2026-12-15_14--32__59.bin` | `269549600` | Hardpoint (`3`, `201101`) | `155 - 250` | `343` | `684.4s` | `10` | `X=[-104.5, -39.5], Z=[-52.0, 86.2]` | |
| `269549600__10557760381839915730__2026-12-15_13--23__59.bin` | `269549600` | Hardpoint (`3`, `201101`) | `250 - 173` | `374` | `729.1s` | `10 (+1)` | `X=[-104.5, -39.6], Z=[-51.7, 85.1]` | Non-zero `footerWord`: `4294932685` |
| `269549652__10557637236859886835__2026-12-15_14--45__59.bin` | `269549652` | Hardpoint (`3`, `201101`) | `250 - 246` | `425` | `910.6s` | `10` | `X=[-45.4, 43.5], Z=[-81.7, 78.3]` | |
| `269549687__10557760381896084742__2026-12-15_13--37__59.bin` | `269549687` | Hardpoint (`3`, `201101`) | `244 - 250` | `468` | `907.8s` | `10 (+2)` | `X=[-26.1, 31.2], Z=[-80.5, 56.3]` | |
| `271712512__10557769177756945862__2026-12-15_12--38__59.bin` | `271712512` | Training (`3`, `106101`) | `0 - 0` | `944` | `1210.7s` | `1 (+5 bots)` | Practice Range | Local POV `AE V0ID RV` |
