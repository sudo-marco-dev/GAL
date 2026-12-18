#!/usr/bin/env python3
"""
Exhaustive, zero-skip line-by-line CODM .bin replay decoder (Python 3 stdlib only).

Decodes EVERY container region, EVERY Protobuf header field path, EVERY chunk frame,
and EVERY unpacked subpacket (all opcodes 0x00..0xff) in a CODM .bin replay file,
emitting a complete line-by-line trace plus exhaustive summary tables.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from pathlib import Path
import struct
from typing import Any


# ---------------------------------------------------------------------------
# Human-readable lookup tables derived from clean-room replay analysis
# ---------------------------------------------------------------------------

PROTO_FIELD_LABELS: dict[str, str] = {
    "f1": "containerVersionBlock",
    "f1.1": "formatVersion",
    "f1.3": "containerFlag3",
    "f1.5": "containerFlag5",
    "f2": "matchMetadataBlock",
    "f2.2": "buildOrServerId",
    "f2.3": "matchConfigWord3",
    "f2.4": "serverPortOrChannel",
    "f2.5": "matchConfigWord5",
    "f2.6": "rosterEntry",
    "f2.6.1": "playerUid",
    "f2.6.2": "initialTeamId (1=T1, 2=T2, 3=Spec)",
    "f2.6.3": "teamSlotIndex (0..4)",
    "f2.6.4": "accountFlags",
    "f2.6.6": "playerProfile",
    "f2.6.6.1": "profileUid",
    "f2.6.6.2": "ignUtf8",
    "f2.6.6.3": "avatarBlock",
    "f2.6.6.3.1": "avatarId",
    "f2.6.6.3.2": "frameId",
    "f2.6.6.3.3": "avatarUrl",
    "f2.6.6.5": "accountLevel",
    "f2.6.6.8": "characterSkinOrCallingCardId",
    "f2.6.6.11": "mpRankPoints",
    "f2.6.6.12": "brRankPoints",
    "f2.6.6.20": "clanName",
    "f2.6.6.29": "uidAscii",
    "f2.6.6.35": "ispCarrier",
    "f2.6.6.36": "networkType (WiFi/5G/4G)",
    "f2.6.6.38": "regionPingFallback",
    "f2.6.6.38.1": "regionId",
    "f2.6.6.38.2": "pingMs",
    "f2.6.6.100": "weaponMastery",
    "f2.6.6.100.1": "masteryWeaponId",
    "f2.6.6.100.4": "masteryCustomWeaponName",
    "f2.6.6.121": "deviceOsVersion",
    "f2.6.6.122": "deviceModel",
    "f2.6.6.123": "deviceGpuBlob",
    "f2.6.6.124": "equippedClassOrBadges",
    "f2.6.6.125": "regionPing",
    "f2.6.6.125.1": "regionId",
    "f2.6.6.125.2": "pingMs",
    "f2.7": "mapId",
    "f2.8": "serverEndpointBlock",
    "f2.9": "serverTokenBlock",
    "f2.12": "recorderHostUid",
    "f2.13": "tickRateConfig (7500)",
    "f2.17": "roomTypeFlag (0=train,1=custom,2=ranked)",
    "f2.19": "matchSessionId",
    "f2.23": "voiceServerUri",
    "f2.28": "modeEnum (3=HP/Train,5=SnD)",
    "f2.30": "matchStartEpochMs",
    "f2.32": "modeRulesBlob",
    "f2.38": "serverPortMirror",
    "f2.42": "playlistTag (200101=SnD,201101=HP,106101=Train)",
}

ENTITY_PROP_NAMES: dict[int, str] = {
    0x0101: "kills",
    0x0102: "deaths",
    0x0103: "equippedWeaponId",
    0x0104: "score",
    0x0106: "maxHpStat106",
    0x0107: "maxHpStat107",
    0x0108: "maxHpStat108",
    0x010b: "zeroInit10b",
    0x010c: "maxHpStat10c",
    0x010e: "zeroInit10e",
    0x0116: "baseStat116",
    0x0117: "baseStat117",
    0x0120: "lifeScoreEvent",
    0x0122: "actorType501",
    0x0123: "assists",
    0x0124: "objectiveTicks",
    0x0126: "streakOrMultiEvent",
    0x0127: "clutchOrPlantEvent",
    0x0129: "damageTotalX100",
    0x012b: "playerLoadoutOrClanVal",
    0x012c: "scorestreakPointsInLife",
    0x012e: "loadoutTierOrClass",
    0x0133: "moveScale1000",
    0x0134: "baseScale1000",
    0x0135: "hardpointStreakOrCap",
    0x013a: "operatorSkillId",
    0x013c: "equippedWeaponOid",
    0x0140: "readiedUtilityItemId",
    0x0141: "readiedUtilityOid",
    0x0143: "charmOrAccessoryId",
    0x0146: "statScale10000",
    0x0151: "actionStanceToggle",
    0x016a: "constant4",
    0x016b: "scale10000_b",
    0x016c: "scale10000_c",
    0x016d: "weaponBlueprintCamoId",
    0x0174: "damageCappedX100",
    0x017c: "operatorSkinId",
    0x0189: "weaponMasteryOrLoadoutPower",
    0x018b: "operatorOrHillTickA",
    0x019d: "lastDeathMatchClockMs",
    0x019e: "operatorOrHillTickB",
    0x01a9: "roundStreakCounterA",
    0x01af: "lastKillMatchClockMs",
    0x01b0: "hardpointUseCounter",
    0x01b3: "rosterOrderIndex",
    0x01b7: "roundStreakCounterB",
    0x01d0: "localScoreMirror",
    0x01d4: "lastSpawnMatchClockMs",
    0x01d6: "aliveFlag",
    0x01f6: "lifeCounter",
    0x01ff: "accountLevel",
}

GLOBAL_PROP_NAMES: dict[int, str] = {
    0x0100: "timeLimitSec",
    0x0101: "roundTimerSec",
    0x0102: "lastKillerEid",
    0x0103: "lastVictimEid",
    0x0104: "bombCarrierEid",
    0x0105: "preRoundOrSetupVal300",
    0x0109: "serverClockSyncMs",
    0x010d: "scoreLimit",
    0x010e: "team1Score",
    0x010f: "team2Score",
    0x0111: "respawnEnabledFlag",
    0x0120: "teamCount2",
    0x0127: "controlTeam1Lives",
    0x0128: "controlTeam2Lives",
    0x0139: "matchEndServerClockMs",
    0x0149: "team1Kills",
    0x014a: "team2Kills",
    0x014c: "preMatchCountdownMs",
    0x014e: "modeKindFlag (0=SnD,3=HP/Train)",
    0x0153: "postMatchFlag",
    0x0154: "constant3",
    0x0155: "constant0",
}

COMPACT8_ENTITY_NAMES: dict[int, str] = {
    0x00: "teamId",
    0x01: "stanceOrPostureState",
    0x13: "aliveLifecycleState (1=alive,5=dead/reset)",
    0x26: "adsOrFireModeToggle (0/1/2)",
    0x41: "weaponSlotOrReloadState",
    0x4a: "combatActionToggle",
}

COMPACT8_GLOBAL_NAMES: dict[int, str] = {
    0x00: "roundNumber",
    0x01: "team1AliveCount",
    0x02: "team2AliveCount",
    0x03: "attackingTeamSide",
    0x27: "activeCombatantsCount",
}

STANCE_MAP: dict[int, str] = {
    0x00: "stand/walk",
    0x01: "jump",
    0x02: "crouch",
    0x09: "prone",
    0x0b: "mantle",
    0x0e: "slide",
}

OPCODE_NAMES: dict[int, str] = {
    0x01: "SESSION_POV_BOOTSTRAP",
    0x03: "MATCH_END_MARKER",
    0x04: "PLAYER_ENTITY_SPAWN_IGN",
    0x05: "ENTITY_CLEANUP_DISCONNECT",
    0x06: "WEAPON_HIT_IMPACT",
    0x07: "ENTITY_SPAWN_SKIN_POS",
    0x08: "KILL_EVENT",
    0x0b: "LOCAL_POV_8BIT_PROPS",
    0x0c: "ENTITY_8BIT_PROPS",
    0x0d: "MATCH_GLOBAL_8BIT_PROPS",
    0x0e: "LOCAL_POV_32BIT_PROPS",
    0x0f: "ENTITY_32BIT_PROPS",
    0x10: "MATCH_GLOBAL_32BIT_PROPS",
    0x11: "ROUND_START_TIMER",
    0x12: "ROUND_END_OUTCOME",
    0x13: "WEAPON_EQUIP_STATE",
    0x15: "UTILITY_PROJECTILE_SPAWN",
    0x16: "PRE_ROUND_COUNTDOWN",
    0x17: "BOMB_PLANT_START",
    0x18: "BOMB_PLANT_ARMED",
    0x19: "UTILITY_DETONATION",
    0x1a: "DROPPED_ITEM_OR_BOMB_WORLD",
    0x1b: "ITEM_OR_BOMB_PICKUP",
    0x1c: "DROPPED_WEAPON_GROUND",
    0x1e: "ENTITY_TRIGGER_OR_LINK",
    0x21: "ENTITY_SPECTATE_OR_EXIT",
    0x28: "ENTITY_RECONNECT_OR_CAM_POS",
    0x29: "PLAYER_WEAPON_AMMO_SLOTS",
    0x2a: "BATCH_WRAPPER_2A",
    0x2e: "COMBAT_ACTION_START (ADS/FIRE)",
    0x2f: "COMBAT_ACTION_STOP (ADS/FIRE)",
    0x31: "SCORESTREAK_COST_REG",
    0x32: "SCORESTREAK_DRONE_MOTION",
    0x33: "ENTITY_STATE_TICK_10B",
    0x34: "ACTOR_WEAPON_INSPECT_SYNC",
    0x35: "MULTI_OBJECT_STATE_BUNDLE",
    0x37: "DAMAGE_HIT_LEDGER",
    0x38: "SCORESTREAK_OR_OBJECT_FLAG",
    0x39: "SCORESTREAK_OR_OBJECT_POS",
    0x3a: "DEPLOYED_TACTICAL_RESTING_POS",
    0x3b: "PLAYER_PERKS_3SLOT",
    0x3c: "ROUND_CLOCK_SYNC",
    0x3d: "WEAPON_FIRE_OR_DRY_SYNC",
    0x3e: "GUNSMITH_LOADOUT_PRESET",
    0x40: "KILLCAM_OR_SPECTATE_LINK",
    0x44: "GUNSMITH_STAT_MODIFIERS",
    0x46: "OBJECT_DESPAWN_SEQ",
    0x4a: "OPERATOR_SKILL_ACTIVATE",
    0x4d: "WEAPON_INITIAL_INSTANCE",
    0x4f: "SUPPLY_BOX_OR_REFILL",
    0x53: "MAP_PROP_ANCHOR_POS",
    0x65: "OBJECT_AND_ACTION_MULTIPLEXER",
    0x67: "ENTITY_IDLE_KEEPALIVE",
    0x6f: "PLAYER_SCORESTREAKS_EQUIPPED",
    0x7a: "INITIAL_READY_FLAG",
    0x7b: "ROUND_END_OBJECT_CLEANUP",
    0x7c: "HARDPOINT_HILL_STATE",
    0x7d: "INTERACTABLE_PROP_SPAWN",
    0x7e: "ENTITY_POS_PING_18B",
    0x80: "LOCAL_PLAYER_COSMETIC_AND_AVATAR_INIT",
    0x81: "GUIDED_SCORESTREAK_3D_PATH",
    0x89: "WEAPON_INSTANCE_ATTACHMENTS",
    0x9b: "LOCAL_POV_MOVEMENT_ANCHOR_32B",
    0x9c: "LOCAL_POV_ANCHOR_ACK_6B",
    0xa2: "TRAINING_END_MARKER",
    0xad: "SINGLE_WRAPPER_AD",
    0xb0: "MATCH_END_MVP_WEAPON_SUMMARY",
    0xb5: "CONTROL_ZONE_CAPTURE_PROGRESS",
    0xb6: "BOOTSTRAP_COMPLETE_ACK",
    0xba: "OPERATOR_SKILL_INIT",
    0xc1: "ENTITY_KINEMATICS_KEYFRAME_41B",
    0xc3: "COMPACT_SNAPSHOT_DELTA",
    0xc5: "BATCH_WRAPPER_C5",
    0xc8: "SERVER_CLOCK_HEARTBEAT_1HZ",
    0xce: "CLIENT_SERVER_CLOCK_SYNC_1HZ",
    0xdb: "ENTITY_UID_LIVE_SIDE_BINDING",
    0xee: "UAV_RADAR_REVEAL",
    0xf2: "PRE_MATCH_LOAD_CLOCK_SYNC",
    0xf3: "PLAYER_LIVE_PING_1HZ",
}


def read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    res, shift = 0, 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7
        if shift > 70:
            raise ValueError("Malformed varint")
    raise ValueError("Truncated varint")


def parse_proto(buf: bytes) -> list[tuple[int, int, Any]]:
    out: list[tuple[int, int, Any]] = []
    pos = 0
    end = len(buf)
    while pos < end:
        tag, pos = read_varint(buf, pos)
        fn, wt = tag >> 3, tag & 7
        if fn <= 0:
            raise ValueError(f"Invalid field {fn}")
        if wt == 0:
            val, pos = read_varint(buf, pos)
        elif wt == 1:
            val = struct.unpack_from("<Q", buf, pos)[0]
            pos += 8
        elif wt == 2:
            ln, pos = read_varint(buf, pos)
            if pos + ln > end:
                raise ValueError("Truncated len-delimited field")
            val = buf[pos : pos + ln]
            pos += ln
        elif wt == 5:
            val = struct.unpack_from("<I", buf, pos)[0]
            pos += 4
        else:
            raise ValueError(f"Unsupported wire type {wt}")
        out.append((fn, wt, val))
    return out


def try_subproto_or_text(b: bytes) -> tuple[str, Any]:
    if len(b) > 0:
        try:
            fields = parse_proto(b)
            if fields and all(1 <= fn <= 500 for fn, _, _ in fields):
                return ("proto", fields)
        except Exception:
            pass
    try:
        s = b.decode("utf-8")
        if all(32 <= ord(c) < 127 or ord(c) >= 160 for c in s):
            return ("str", s)
    except Exception:
        pass
    return ("bytes", b.hex())


def dump_proto_lines(buf: bytes, prefix: str, lines: list[str], indent: int = 2) -> None:
    for fn, wt, val in parse_proto(buf):
        path = f"{prefix}.{fn}" if prefix else f"f{fn}"
        label = PROTO_FIELD_LABELS.get(path, "")
        label_str = f" [{label}]" if label else ""
        pad = " " * indent
        if wt == 2:
            kind, parsed = try_subproto_or_text(val)
            if kind == "proto":
                lines.append(f"{pad}{path} (wt=2, {len(val)}B submsg){label_str}:")
                dump_proto_lines(val, path, lines, indent + 2)
            elif kind == "str":
                lines.append(f"{pad}{path} (wt=2, str {len(val)}B){label_str} = {parsed!r}")
            else:
                lines.append(f"{pad}{path} (wt=2, bytes {len(val)}B){label_str} = {parsed}")
        else:
            lines.append(f"{pad}{path} (wt={wt}){label_str} = {val}")


def unpack_subpackets(pkt: bytes) -> list[tuple[bytes, str]]:
    """Unpack recursive 0x2a/0xc5/0xad batches, preserving wrapper path."""
    if not pkt:
        return []
    op = pkt[0]
    if op in (0x2A, 0xC5) and len(pkt) >= 2:
        cnt = pkt[1]
        off = 2
        slices: list[bytes] = []
        for _ in range(cnt):
            if off + 2 > len(pkt):
                return [(pkt, "atomic")]
            sln = struct.unpack_from("<H", pkt, off)[0]
            off += 2
            if off + sln > len(pkt):
                return [(pkt, "atomic")]
            slices.append(pkt[off : off + sln])
            off += sln
        if off != len(pkt):
            return [(pkt, "atomic")]
        out: list[tuple[bytes, str]] = []
        for idx, s in enumerate(slices):
            for leaf, tag in unpack_subpackets(s):
                out.append((leaf, f"0x{op:02x}[{idx}/{cnt}]->{tag}" if tag != "atomic" else f"0x{op:02x}[{idx}/{cnt}]"))
        return out
    if op == 0xAD and len(pkt) >= 3:
        sln = struct.unpack_from("<H", pkt, 1)[0]
        if 3 + sln == len(pkt):
            out = []
            for leaf, tag in unpack_subpackets(pkt[3:]):
                out.append((leaf, f"0xad->{tag}" if tag != "atomic" else "0xad"))
            return out
    return [(pkt, "atomic")]


def read_cstr(buf: bytes, start: int) -> str:
    if start >= len(buf):
        return ""
    nul = buf.find(b"\x00", start)
    raw = buf[start:nul] if nul != -1 else buf[start:]
    return raw.decode("utf-8", errors="replace")


def decode_c3_summary(sub: bytes) -> str:
    if len(sub) < 6:
        return f"truncated len={len(sub)} hex={sub.hex()}"
    flag = sub[1]
    if flag in (0x00, 0x01):
        seq = sub[2] | (sub[3] << 8)
        u4 = sub[4]
        cnt = sub[5]
        p = 6
    elif flag == 0x81 and len(sub) >= 9:
        seq = sub[5] | (sub[6] << 8)
        u4 = sub[7]
        cnt = sub[8]
        p = 9
    else:
        return f"flag=0x{flag:02x} len={len(sub)} hex={sub.hex()}"

    recs: list[str] = []
    ok = True
    for _ in range(cnt):
        if p + 3 > len(sub):
            ok = False
            break
        if (sub[p + 2] & 0x80) == 0:
            if p + 23 > len(sub):
                ok = False
                break
            flg = sub[p + 21]
            extra = (1 if (flg & 0x20) else 0) + (1 if ((flg & 0x50) == 0x40) else 0) + (1 if (flg & 0x80) else 0)
            if p + 23 + extra > len(sub):
                ok = False
                break
            x = ((sub[p] | (sub[p + 1] << 8) | (sub[p + 2] << 16)) - 0x400000) / 100.0
            y = ((sub[p + 3] | (sub[p + 4] << 8) | (sub[p + 5] << 16)) - 0x400000) / 100.0
            z = ((sub[p + 6] | (sub[p + 7] << 8) | (sub[p + 8] << 16)) - 0x400000) / 100.0
            yaw = (sub[p + 15] * 360.0) / 256.0
            slot = sub[p + 22]
            recs.append(f"FULL(slot={slot}, xyz=({x:.2f},{y:.2f},{z:.2f}), yaw={yaw:.1f}, flg=0x{flg:02x})")
            p += 23 + extra
        else:
            if p + 12 > len(sub):
                ok = False
                break
            mask = sub[p + 11]
            extra = (
                (1 if (mask & 1) else 0)
                + (1 if (mask & 2) else 0)
                + (1 if (mask & 4) else 0)
                + (2 if (mask & 8) else 0)
                + (1 if (mask & 32) else 0)
                + (1 if ((mask & 0x50) == 0x40) else 0)
                + (1 if (mask & 128) else 0)
            )
            if p + 12 + extra > len(sub):
                ok = False
                break
            dx = ((sub[p] | (sub[p + 1] << 8)) - 0xC000) / 100.0
            dz = (((sub[p + 2] << 8) | sub[p + 3]) - 0xC000) / 100.0
            dy = ((sub[p + 4] | ((sub[p + 5] & 0x0F) << 8)) - 0x800) / 100.0
            slot = sub[p + 10]
            yaw_part = f", yaw={((sub[p + 12] * 360.0) / 256.0):.1f}" if (mask & 1) else ""
            recs.append(f"DELTA(slot={slot}, dxyz=({dx:+.2f},{dy:+.2f},{dz:+.2f}){yaw_part}, mask=0x{mask:02x})")
            p += 12 + extra
    if not ok or p != len(sub):
        return f"flag=0x{flag:02x} seq={seq} cnt={cnt} partial={len(recs)} tail={sub[p:].hex()}"
    return f"flag=0x{flag:02x} seq={seq} u={u4} cnt={cnt} [{'; '.join(recs)}]"


def decode_subpacket_line(sub: bytes) -> str:
    op = sub[0]
    ln = len(sub)
    name = OPCODE_NAMES.get(op, f"UNKNOWN_0x{op:02X}")

    if op == 0x04 and ln >= 7:
        eid = struct.unpack_from("<I", sub, 1)[0]
        team = sub[5]
        ign = read_cstr(sub, 6)
        return f"{name} eid={eid} team={team} ign={ign!r} tailHex={sub[46:].hex()[:64]}"

    if op == 0xDB and ln >= 11:
        eid, session_word = struct.unpack_from("<II", sub, 1)
        live_side = sub[9]
        uid = read_cstr(sub, 10)
        return f"{name} eid={eid} word=0x{session_word:08x} liveSide={live_side} uid={uid!r}"

    if op == 0xC1 and ln == 41:
        eid = struct.unpack_from("<I", sub, 1)[0]
        x, y, z = struct.unpack_from("<iii", sub, 5)
        pitch = struct.unpack_from("<b", sub, 17)[0]
        yaw = (sub[18] * 360.0) / 256.0
        fine_yaw = sub[19]
        vx, vy, vz = struct.unpack_from("<hhh", sub, 20)
        stance_b = sub[26]
        stance = STANCE_MAP.get(stance_b, f"0x{stance_b:02x}")
        clock_ms = struct.unpack_from("<I", sub, 27)[0]
        move_flag = sub[32]
        tick = struct.unpack_from("<I", sub, 37)[0]
        return (
            f"{name} eid={eid} pos=({x/100:.2f},{y/100:.2f},{z/100:.2f}) "
            f"pitch={pitch} yaw={yaw:.1f}(f={fine_yaw}) vel=({vx/100:.2f},{vy/100:.2f},{vz/100:.2f}) "
            f"stance={stance}(0x{stance_b:02x}) moveFlag=0x{move_flag:02x} clockMs={clock_ms} tick={tick}"
        )

    if op == 0x9B and ln == 32:
        eid = struct.unpack_from("<I", sub, 1)[0]
        f5, f6, ammo = sub[5], sub[6], sub[7]
        x, y, z = struct.unpack_from("<iii", sub, 13)
        wid = struct.unpack_from("<I", sub, 25)[0]
        yaw = (sub[29] * 360.0) / 256.0
        pitch = struct.unpack_from("<b", sub, 30)[0]
        return (
            f"{name} eid={eid} flags=({f5},{f6}) ammo={ammo} "
            f"pos=({x/100:.2f},{y/100:.2f},{z/100:.2f}) wid={wid} yaw={yaw:.1f} pitch={pitch} b31=0x{sub[31]:02x}"
        )

    if op == 0x9C and ln == 6:
        eid = struct.unpack_from("<I", sub, 1)[0]
        return f"{name} eid={eid} state={sub[5]}"

    if op == 0xC3:
        return f"{name} {decode_c3_summary(sub)}"

    if op == 0x06 and ln >= 45:
        atk, tgt = struct.unpack_from("<II", sub, 1)
        tx, ty, tz, ax, ay, az = struct.unpack_from("<iiiiii", sub, 11)
        dmg, hit_flag, hitbox, wid = struct.unpack_from("<IBBI", sub, 35)
        extra = ""
        if ln >= 109:
            ix, iy, iz = struct.unpack_from("<iii", sub, 45)
            hp_after = struct.unpack_from("<I", sub, 61)[0]
            burst_idx = struct.unpack_from("<I", sub, 86)[0]
            shot_seq = struct.unpack_from("<I", sub, 91)[0]
            extra = f" impact=({ix/100:.2f},{iy/100:.2f},{iz/100:.2f}) hpAfter={hp_after/100:.2f} burst={burst_idx} shotSeq={shot_seq}"
        return (
            f"{name} atk={atk} tgt={tgt} wid={wid} dmg={dmg/100:.2f} flag={hit_flag} hitbox={hitbox} "
            f"atkPos=({ax/100:.2f},{ay/100:.2f},{az/100:.2f}) tgtPos=({tx/100:.2f},{ty/100:.2f},{tz/100:.2f}){extra}"
        )

    if op == 0x08 and ln >= 30:
        killer, victim, wid = struct.unpack_from("<III", sub, 1)
        kx, ky, kz = struct.unpack_from("<iii", sub, 18)
        return f"{name} killer={killer} victim={victim} wid={wid} pos=({kx/100:.2f},{ky/100:.2f},{kz/100:.2f}) tail={sub[30:].hex()}"

    if op == 0x07 and ln >= 20:
        eid = struct.unpack_from("<I", sub, 1)[0]
        x, y, z = struct.unpack_from("<iii", sub, 5)
        skin = struct.unpack_from("<I", sub, 17)[0] if ln >= 21 else 0
        oid = struct.unpack_from("<I", sub, 41)[0] if ln >= 45 else 0
        return f"{name} eid={eid} pos=({x/100:.2f},{y/100:.2f},{z/100:.2f}) skin={skin} oid={oid}"

    if op == 0x0F and ln >= 7:
        eid, cnt = struct.unpack_from("<IH", sub, 1)
        pairs = []
        for i in range(cnt):
            if 7 + (i + 1) * 6 <= ln:
                pid, val = struct.unpack_from("<HI", sub, 7 + i * 6)
                pname = ENTITY_PROP_NAMES.get(pid, f"0x{pid:04x}")
                pairs.append(f"{pname}(0x{pid:04x})={val}")
        return f"{name} eid={eid} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0x0E and ln >= 3:
        cnt = struct.unpack_from("<H", sub, 1)[0]
        pairs = []
        for i in range(cnt):
            if 3 + (i + 1) * 6 <= ln:
                pid, val = struct.unpack_from("<HI", sub, 3 + i * 6)
                pname = ENTITY_PROP_NAMES.get(pid, f"0x{pid:04x}")
                pairs.append(f"{pname}(0x{pid:04x})={val}")
        return f"{name} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0x10 and ln >= 3:
        cnt = struct.unpack_from("<H", sub, 1)[0]
        pairs = []
        for i in range(cnt):
            if 3 + (i + 1) * 6 <= ln:
                pid, val = struct.unpack_from("<HI", sub, 3 + i * 6)
                pname = GLOBAL_PROP_NAMES.get(pid, f"0x{pid:04x}")
                pairs.append(f"{pname}(0x{pid:04x})={val}")
        return f"{name} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0x0C and ln >= 6:
        eid, cnt = struct.unpack_from("<IB", sub, 1)
        pairs = []
        for i in range(cnt):
            if 6 + (i + 1) * 2 <= ln:
                k, v = sub[6 + i * 2], sub[6 + i * 2 + 1]
                kname = COMPACT8_ENTITY_NAMES.get(k, f"0x{k:02x}")
                pairs.append(f"{kname}(0x{k:02x})={v}")
        return f"{name} eid={eid} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0x0B and ln >= 2:
        cnt = sub[1]
        pairs = []
        for i in range(cnt):
            if 2 + (i + 1) * 2 <= ln:
                k, v = sub[2 + i * 2], sub[2 + i * 2 + 1]
                kname = COMPACT8_ENTITY_NAMES.get(k, f"0x{k:02x}")
                pairs.append(f"{kname}(0x{k:02x})={v}")
        return f"{name} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0x0D and ln >= 2:
        cnt = sub[1]
        pairs = []
        for i in range(cnt):
            if 2 + (i + 1) * 2 <= ln:
                k, v = sub[2 + i * 2], sub[2 + i * 2 + 1]
                kname = COMPACT8_GLOBAL_NAMES.get(k, f"0x{k:02x}")
                pairs.append(f"{kname}(0x{k:02x})={v}")
        return f"{name} cnt={cnt} [{', '.join(pairs)}]"

    if op == 0xF3 and ln >= 12:
        eid, ping_ms, seq = struct.unpack_from("<IIH", sub, 1)
        return f"{name} eid={eid} pingMs={ping_ms} seq={seq} b11={sub[11]}"

    if op == 0xF2 and ln >= 17:
        eid, w1, w2, clk1, clk2 = struct.unpack_from("<IHHII", sub, 1)
        return f"{name} eid={eid} u1={w1} u2={w2} clk1={clk1} clk2={clk2}"

    if op == 0xC8 and ln >= 5:
        clk = struct.unpack_from("<I", sub, 1)[0]
        return f"{name} serverClockMs={clk}"

    if op == 0xCE and ln >= 9:
        c1, c2 = struct.unpack_from("<II", sub, 1)
        return f"{name} word1={c1} clientClockMs={c2}"

    if op in (0x2E, 0x2F) and ln >= 5:
        eid = struct.unpack_from("<I", sub, 1)[0]
        return f"{name} eid={eid}"

    if op == 0x33 and ln >= 10:
        eid = struct.unpack_from("<I", sub, 1)[0]
        return f"{name} eid={eid} payload={sub[5:].hex()}"

    if op == 0x13 and ln >= 46:
        eid, wid = struct.unpack_from("<II", sub, 1)
        mag, res = struct.unpack_from("<HH", sub, 42)
        return f"{name} eid={eid} wid={wid} mag={mag} reserve={res} len={ln}"

    if op == 0x3E and ln >= 176:
        eid = struct.unpack_from("<I", sub, 1)[0]
        slot = sub[6]
        preset_name = read_cstr(sub[:40], 8)
        primary = struct.unpack_from("<I", sub, 42)[0]
        atts = [struct.unpack_from("<I", sub, o)[0] for o in (50, 54, 58, 62, 66)]
        atts = [a for a in atts if 30_000_000 <= a < 40_000_000]
        sec1, sec2 = struct.unpack_from("<I", sub, 86)[0], struct.unpack_from("<I", sub, 110)[0]
        lethal = struct.unpack_from("<I", sub, 136)[0]
        tact = struct.unpack_from("<I", sub, 149)[0]
        perks = [struct.unpack_from("<I", sub, o)[0] for o in (162, 167, 172)]
        perks = [p for p in perks if 50_000_000 <= p < 60_000_000]
        return (
            f"{name} eid={eid} slot={slot} name={preset_name!r} primary={primary} "
            f"atts={atts} sec={sec1 or sec2} lethal={lethal} tact={tact} perks={perks}"
        )

    if op == 0x3B and ln >= 22:
        eid = struct.unpack_from("<I", sub, 1)[0]
        cnt = sub[6]
        perks = []
        p = 7
        for _ in range(cnt):
            if p + 5 <= ln:
                pk, sl = struct.unpack_from("<IB", sub, p)
                perks.append(f"slot{sl}:{pk}")
                p += 5
        return f"{name} eid={eid} perks=[{', '.join(perks)}]"

    if op == 0x6F and ln >= 28:
        eid = struct.unpack_from("<I", sub, 1)[0]
        cnt = sub[5]
        streaks = []
        p = 6
        for _ in range(cnt):
            if p + 5 <= ln:
                sl, sid = struct.unpack_from("<BI", sub, p)
                streaks.append(f"s{sl}:{sid}")
                p += 5
        op_slot, op_id = struct.unpack_from("<BI", sub, p) if p + 5 <= ln else (0, 0)
        return f"{name} eid={eid} streaks=[{', '.join(streaks)}] opSlot={op_slot} opId={op_id}"

    if op == 0x31 and ln >= 19:
        sid, cost, z, eid = struct.unpack_from("<IIII", sub, 1)
        return f"{name} eid={eid} streakId={sid} cost={cost} z={z} tail={sub[17:].hex()}"

    if op == 0x15 and ln >= 25:
        oid, item_id, owner = struct.unpack_from("<III", sub, 1)
        x, y, z = struct.unpack_from("<iii", sub, 13)
        return f"{name} oid={oid} itemId={item_id} owner={owner} pos=({x/100:.2f},{y/100:.2f},{z/100:.2f})"

    if op == 0x19 and ln >= 37:
        oid, item_id = struct.unpack_from("<II", sub, 1)
        x, y, z = struct.unpack_from("<iii", sub, 25)
        return f"{name} oid={oid} itemId={item_id} pos=({x/25600:.2f},{y/25600:.2f},{z/25600:.2f})"

    if op == 0x3A and ln >= 21:
        oid = struct.unpack_from("<I", sub, 1)[0]
        x, y, z = struct.unpack_from("<iii", sub, 9)
        return f"{name} oid={oid} pos=({x/25600:.2f},{y/25600:.2f},{z/25600:.2f})"

    if op == 0x7C and ln >= 15:
        hill, clock_ms, ctrl, rem_ms, lock_ms = struct.unpack_from("<BIBII", sub, 1)
        return f"{name} hill={hill} ctrl={ctrl} clockMs={clock_ms} remMs={rem_ms} lockMs={lock_ms}"

    if op == 0x7B and ln >= 2:
        cnt = sub[1]
        oids = [struct.unpack_from("<I", sub, 2 + i * 4)[0] for i in range(cnt) if 2 + (i + 1) * 4 <= ln]
        return f"{name} cnt={cnt} oids={oids}"

    if op == 0x11 and ln >= 13:
        tlim, rtimer, active = struct.unpack_from("<III", sub, 1)
        return f"{name} timeLimitSec={tlim} roundTimerSec={rtimer} active={active}"

    if op == 0x12 and ln >= 22:
        mode_w, rtype, winner, reason, active_p, wbyte = struct.unpack_from("<IIIBIB", sub, 1)
        return f"{name} modeWord=0x{mode_w:08x} rtype={rtype} winner={winner} reason={reason} players={active_p}"

    if op == 0x16 and ln >= 21:
        a, b, c, d, e = struct.unpack_from("<IIIII", sub, 1)
        return f"{name} vals=({a},{b},{c},{d},{e})"

    if op == 0x3C and ln == 12:
        f1, clk_ms, tlim = struct.unpack_from("<HII", sub, 1)
        return f"{name} flag=0x{f1:04x} clockMs={clk_ms} timeLimitSec={tlim}"

    if op == 0x65 and ln >= 9:
        eid, sub_a, sub_b = struct.unpack_from("<IHH", sub, 1)
        return f"{name} eid={eid} subcmd=(0x{sub_a:04x},0x{sub_b:04x}) len={ln} body={sub[9:37].hex()}"

    if op == 0x7E and ln >= 18:
        b1 = sub[1]
        eid = struct.unpack_from("<I", sub, 2)[0]
        x, y, z = struct.unpack_from("<iii", sub, 6)
        return f"{name} b1={b1} eid={eid} pos=({x/100:.2f},{y/100:.2f},{z/100:.2f})"

    if op == 0x46 and ln >= 11:
        seq, oid, tail = struct.unpack_from("<IIH", sub, 1)
        return f"{name} seq={seq} oid={oid} tail={tail}"

    if op == 0x17 and ln >= 11:
        eid, item_id, flag = struct.unpack_from("<IIH", sub, 1)
        return f"{name} eid={eid} itemId={item_id} flag={flag}"

    if op == 0x18 and ln >= 23:
        eid, item_id, f1, x, y, z = struct.unpack_from("<IIHiii", sub, 1)
        return f"{name} eid={eid} itemId={item_id} f={f1} pos=({x/100:.2f},{y/100:.2f},{z/100:.2f})"

    if op == 0x1B and ln >= 18:
        eid, oid, item_id = struct.unpack_from("<III", sub, 1)
        return f"{name} eid={eid} oid={oid} itemId={item_id} tail={sub[13:].hex()}"

    return f"{name} len={ln} hex={sub.hex()}"


def decode_file(bin_path: Path, out_path: Path) -> None:
    data = bin_path.read_bytes()
    total_len = len(data)
    hlen = struct.unpack_from("<I", data, 0)[0]
    footer_word, final_ts = struct.unpack_from("<If", data, total_len - 8)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    header_lines: list[str] = [
        f"=== CODM .bin FULL LINE-BY-LINE DECODE ===",
        f"File: {bin_path.name}",
        f"Total Bytes: {total_len}",
        f"[0x00000000..0x00000004] headerLen (uint32le) = {hlen}",
        f"[0x00000004..0x{4 + hlen:08x}] headerProto ({hlen} bytes):",
    ]
    dump_proto_lines(data[4 : 4 + hlen], "", header_lines, indent=2)

    op_counts: Counter[int] = Counter()
    wrapper_counts: Counter[int] = Counter()
    chunk_count = 0
    sub_count = 0

    off = 4 + hlen
    stream_end = total_len - 8

    with out_path.open("w", encoding="utf-8") as fp:
        for line in header_lines:
            fp.write(line + "\n")
        fp.write(f"\n=== CHUNK STREAM [0x{off:08x}..0x{stream_end:08x}] ===\n")

        while off < stream_end:
            c_off = off
            cidx, ts, plen = struct.unpack_from("<ifI", data, off)
            payload = data[off + 12 : off + 12 + plen]
            off += 12 + plen
            chunk_count += 1
            if payload:
                wrapper_counts[payload[0]] += 1
            subs = unpack_subpackets(payload)
            fp.write(f"CHUNK#{chunk_count - 1} @0x{c_off:08x} idx={cidx} t={ts:.4f}s plen={plen} subs={len(subs)}\n")
            for s_idx, (sub, wpath) in enumerate(subs):
                sub_count += 1
                op_counts[sub[0]] += 1
                decoded = decode_subpacket_line(sub)
                fp.write(f"  [{s_idx}] ({wpath}) op=0x{sub[0]:02x} {decoded}\n")

        fp.write(f"\n=== TRAILER [0x{stream_end:08x}..0x{total_len:08x}] ===\n")
        fp.write(f"footerWord (uint32le) = {footer_word} (0x{footer_word:08x})\n")
        fp.write(f"finalTimestampSec (float32le) = {final_ts}\n")
        fp.write(f"\n=== SUMMARY ===\n")
        fp.write(f"Parsed Offset End: 0x{off:08x} (Expected: 0x{stream_end:08x}, exact={off == stream_end})\n")
        fp.write(f"Total Chunks: {chunk_count}, Total Leaf Subpackets: {sub_count}\n")
        fp.write("Opcode Counts:\n")
        for op, cnt in op_counts.most_common():
            fp.write(f"  0x{op:02x} ({OPCODE_NAMES.get(op, 'UNKNOWN')}): {cnt}\n")

    print(f"Wrote {out_path} ({chunk_count} chunks, {sub_count} subpackets, exact_end={off == stream_end})")


def main() -> None:
    ap = argparse.ArgumentParser(description="Exhaustive line-by-line CODM .bin replay decoder")
    ap.add_argument("bin_file", type=Path, help="Path to .bin replay file")
    ap.add_argument("-o", "--output", type=Path, required=True, help="Output decoded text file path")
    args = ap.parse_args()
    decode_file(args.bin_file, args.output)


if __name__ == "__main__":
    main()
