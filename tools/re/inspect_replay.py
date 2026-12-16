#!/usr/bin/env python3
"""
Standalone clean-room CODM .bin replay inspector (Python 3.14, stdlib only).
Passively decodes outer framing, Protobuf header, recursive packet batches,
entity bindings, kills, scores, Hardpoint hills, S&D rounds, and world bounds.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import struct
import sys
from pathlib import Path
from typing import Any


class ReplayDecodeError(Exception):
    pass


def read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    result = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7
        if shift > 70:
            raise ReplayDecodeError("Malformed protobuf varint")
    raise ReplayDecodeError("Truncated protobuf varint")


def parse_proto(buf: bytes) -> dict[int, list[Any]]:
    fields: dict[int, list[Any]] = {}
    pos = 0
    end = len(buf)
    while pos < end:
        tag, pos = read_varint(buf, pos)
        field_num = tag >> 3
        wire_type = tag & 0x07
        if wire_type == 0:
            val, pos = read_varint(buf, pos)
        elif wire_type == 1:
            if pos + 8 > end:
                raise ReplayDecodeError("Truncated protobuf fixed64")
            val = struct.unpack_from("<Q", buf, pos)[0]
            pos += 8
        elif wire_type == 2:
            length, pos = read_varint(buf, pos)
            if pos + length > end:
                raise ReplayDecodeError("Truncated protobuf length-delimited field")
            val = buf[pos : pos + length]
            pos += length
        elif wire_type == 5:
            if pos + 4 > end:
                raise ReplayDecodeError("Truncated protobuf fixed32")
            val = struct.unpack_from("<I", buf, pos)[0]
            pos += 4
        else:
            raise ReplayDecodeError(f"Unsupported protobuf wire type {wire_type}")
        fields.setdefault(field_num, []).append(val)
    return fields


def unpack_subpackets(pkt: bytes) -> list[bytes]:
    if not pkt:
        return []
    op = pkt[0]
    if op in (0x2A, 0xC5) and len(pkt) >= 2:
        count = pkt[1]
        off = 2
        slices: list[bytes] = []
        for _ in range(count):
            if off + 2 > len(pkt):
                return [pkt]
            sub_len = struct.unpack_from("<H", pkt, off)[0]
            off += 2
            if off + sub_len > len(pkt):
                return [pkt]
            slices.append(pkt[off : off + sub_len])
            off += sub_len
        if off != len(pkt):
            return [pkt]
        out: list[bytes] = []
        for s in slices:
            out.extend(unpack_subpackets(s))
        return out
    if op == 0xAD and len(pkt) >= 3:
        sub_len = struct.unpack_from("<H", pkt, 1)[0]
        if 3 + sub_len == len(pkt):
            return unpack_subpackets(pkt[3:])
    return [pkt]


def read_cstr(buf: bytes, start: int) -> str:
    nul = buf.find(b"\x00", start)
    raw = buf[start:nul] if nul != -1 else buf[start:]
    return raw.decode("utf-8", errors="replace")


def normalize_ign(ign: str) -> str:
    return " ".join(ign.replace("\u00a0", " ").split())


def infer_mode(playlist_tag: int, mode_enum: int) -> str:
    if playlist_tag == 200101:
        return "snd"
    if playlist_tag == 201101:
        return "hardpoint"
    if playlist_tag == 106101:
        return "training"
    if mode_enum == 5:
        return "snd"
    if mode_enum == 3:
        return "hardpoint"
    return "unknown"


def inspect_file(path: Path) -> dict[str, Any]:
    data = path.read_bytes()
    total_len = len(data)
    if total_len < 28:
        raise ReplayDecodeError(f"{path.name}: file too small ({total_len} bytes)")

    header_len = struct.unpack_from("<I", data, 0)[0]
    if header_len < 16 or 4 + header_len > total_len - 8:
        raise ReplayDecodeError(f"{path.name}: invalid header_len {header_len}")

    header_bytes = data[4 : 4 + header_len]
    root = parse_proto(header_bytes)
    f1 = parse_proto(root[1][0]) if 1 in root else {}
    f2 = parse_proto(root[2][0]) if 2 in root else {}

    format_version = f1.get(1, [0])[0]
    map_id = f2.get(7, [0])[0]
    recorder_uid = str(f2.get(12, [0])[0])
    tick_config = f2.get(13, [0])[0]
    match_session_id = str(f2.get(19, [0])[0])
    voice_uri = f2[23][0].decode("utf-8", errors="replace") if 23 in f2 else ""
    region = "garena" if ("sg.voice" in voice_uri or "garena" in voice_uri) else "global"
    mode_enum = f2.get(28, [0])[0]
    recorded_at_ms = f2.get(30, [0])[0]
    rules = parse_proto(f2[32][0]) if 32 in f2 else {}
    time_limit_sec = rules.get(1, [0])[0]
    score_limit = rules.get(2, [0])[0]
    playlist_tag = f2.get(42, [0])[0]
    mode = infer_mode(playlist_tag, mode_enum)

    roster: list[dict[str, Any]] = []
    uid_to_roster: dict[str, dict[str, Any]] = {}
    for entry_bytes in f2.get(6, []):
        entry = parse_proto(entry_bytes)
        uid = str(entry.get(1, [0])[0])
        team = entry.get(2, [0])[0]
        slot = entry.get(3, [0])[0]
        prof = parse_proto(entry[6][0]) if 6 in entry else {}
        ign = prof[2][0].decode("utf-8", errors="replace") if 2 in prof else ""
        clan = prof[20][0].decode("utf-8", errors="replace") if 20 in prof else ""
        os_str = prof[121][0].decode("utf-8", errors="replace") if 121 in prof else ""
        rec = {
            "uid": uid,
            "team": team,
            "slot": slot,
            "ign": ign,
            "clan": clan,
            "os": os_str,
            "isSpectator": team == 3,
        }
        roster.append(rec)
        uid_to_roster[uid] = rec

    stream_end = total_len - 8
    off = 4 + header_len
    chunk_count = 0
    last_chunk_ts = 0.0

    # First & single pass telemetry extraction
    eid_04: dict[int, tuple[int, str]] = {}
    eid_db: dict[int, str] = {}
    active_eids: set[int] = set()
    bot_eids: set[int] = set()
    saw_0e = False

    kills: list[dict[str, Any]] = []
    entity_stats: dict[int, dict[str, int]] = {}
    deferred_0e: list[tuple[int, int]] = []
    latest_pos_cm: dict[int, tuple[int, int, int]] = {}

    min_x = min_y = min_z = math.inf
    max_x = max_y = max_z = -math.inf

    def update_bounds(x_cm: int, y_cm: int, z_cm: int) -> None:
        nonlocal min_x, max_x, min_y, max_y, min_z, max_z
        xm, ym, zm = x_cm / 100.0, y_cm / 100.0, z_cm / 100.0
        if xm < min_x:
            min_x = xm
        if xm > max_x:
            max_x = xm
        if ym < min_y:
            min_y = ym
        if ym > max_y:
            max_y = ym
        if zm < min_z:
            min_z = zm
        if zm > max_z:
            max_z = zm

    def ensure_stats(eid: int) -> dict[str, int]:
        return entity_stats.setdefault(
            eid,
            {"kills": 0, "deaths": 0, "score": 0, "assists": 0, "objTicks": 0, "damage": 0},
        )

    def apply_prop(stats: dict[str, int], pid: int, val: int, only_if_zero: bool = False) -> None:
        if pid == 0x0101 and (not only_if_zero or stats["kills"] == 0):
            stats["kills"] = val
        elif pid == 0x0102 and (not only_if_zero or stats["deaths"] == 0):
            stats["deaths"] = val
        elif pid == 0x0104 and (not only_if_zero or stats["score"] == 0):
            stats["score"] = val
        elif pid == 0x0123 and (not only_if_zero or stats["assists"] == 0):
            stats["assists"] = val
        elif pid == 0x0124 and (not only_if_zero or stats["objTicks"] == 0):
            stats["objTicks"] = val
        elif pid == 0x0129 and (not only_if_zero or stats["damage"] == 0):
            stats["damage"] = val // 100

    # Match global state
    team1_score = 0
    team2_score = 0
    prop_score_limit = score_limit
    team1_kills_prop = 0
    team2_kills_prop = 0

    # Hardpoint state
    hp_last_key: tuple[int, int] | None = None
    hp_segments: list[dict[str, Any]] = []
    hp_hold_samples: dict[int, list[tuple[float, float]]] = {}
    current_hill_idx = 255
    current_ctrl = 255

    # S&D state
    snd_rounds: list[dict[str, Any]] = []
    snd_active: dict[str, Any] | None = None
    prev_timer = 0
    prev_carrier = 0
    bomb_planted = False
    plant_ms = 0
    raw_0x10_events: list[tuple[int, int, int]] = []  # (t_ms, pid, val)

    # Utility & loadout tracking
    util_spawns: set[int] = set()
    util_detonations = 0
    drone_track_pts = 0
    loadout_slots: set[tuple[int, int]] = set()

    while off < stream_end:
        if off + 12 > stream_end:
            raise ReplayDecodeError(f"{path.name}: truncated chunk header at {off}")
        _cidx, ts_sec, plen = struct.unpack_from("<IfI", data, off)
        off += 12
        if off + plen > stream_end:
            raise ReplayDecodeError(f"{path.name}: truncated chunk payload at {off}")
        payload = data[off : off + plen]
        off += plen
        chunk_count += 1
        last_chunk_ts = ts_sec
        t_ms = round(ts_sec * 1000)

        for sub in unpack_subpackets(payload):
            if not sub:
                continue
            op = sub[0]

            if op == 0x04 and len(sub) >= 7:
                eid = struct.unpack_from("<I", sub, 1)[0]
                team = sub[5]
                ign = read_cstr(sub, 6)
                eid_04[eid] = (team, ign)
                if eid >= 20000:
                    bot_eids.add(eid)
                else:
                    active_eids.add(eid)

            elif op == 0xDB and len(sub) >= 11:
                eid = struct.unpack_from("<I", sub, 1)[0]
                uid_ascii = read_cstr(sub, 10)
                if uid_ascii:
                    eid_db[eid] = uid_ascii
                if eid < 20000:
                    active_eids.add(eid)

            elif op == 0xC1 and len(sub) == 41:
                eid = struct.unpack_from("<I", sub, 1)[0]
                x, y, z = struct.unpack_from("<iii", sub, 5)
                latest_pos_cm[eid] = (x, y, z)
                update_bounds(x, y, z)
                if eid < 20000:
                    active_eids.add(eid)
                else:
                    bot_eids.add(eid)

            elif op == 0x9B and len(sub) == 32:
                eid = struct.unpack_from("<I", sub, 1)[0]
                x, y, z = struct.unpack_from("<iii", sub, 13)
                latest_pos_cm[eid] = (x, y, z)
                update_bounds(x, y, z)
                if eid < 20000:
                    active_eids.add(eid)
                else:
                    bot_eids.add(eid)

            elif op == 0x06 and len(sub) >= 45:
                ax, ay, az = struct.unpack_from("<iii", sub, 11)
                tx, ty, tz = struct.unpack_from("<iii", sub, 23)
                update_bounds(ax, ay, az)
                update_bounds(tx, ty, tz)

            elif op == 0x08 and len(sub) >= 30:
                killer_eid, victim_eid, weapon_id = struct.unpack_from("<III", sub, 1)
                kx, ky, kz = struct.unpack_from("<iii", sub, 18)
                update_bounds(kx, ky, kz)
                kills.append(
                    {
                        "tMs": t_ms,
                        "killerEid": killer_eid,
                        "victimEid": victim_eid,
                        "weaponId": weapon_id,
                        "x": kx / 100.0,
                        "y": ky / 100.0,
                        "z": kz / 100.0,
                    }
                )

            elif op == 0x0F and len(sub) >= 7:
                eid = struct.unpack_from("<I", sub, 1)[0]
                cnt = struct.unpack_from("<H", sub, 5)[0]
                if 7 + cnt * 6 <= len(sub):
                    st = ensure_stats(eid)
                    for i in range(cnt):
                        pid, val = struct.unpack_from("<HI", sub, 7 + i * 6)
                        apply_prop(st, pid, val)

            elif op == 0x0E and len(sub) >= 3:
                saw_0e = True
                cnt = struct.unpack_from("<H", sub, 1)[0]
                if 3 + cnt * 6 <= len(sub):
                    for i in range(cnt):
                        pid, val = struct.unpack_from("<HI", sub, 3 + i * 6)
                        deferred_0e.append((pid, val))

            elif op == 0x10 and len(sub) >= 3:
                cnt = struct.unpack_from("<H", sub, 1)[0]
                if 3 + cnt * 6 <= len(sub):
                    for i in range(cnt):
                        pid, val = struct.unpack_from("<HI", sub, 3 + i * 6)
                        raw_0x10_events.append((t_ms, pid, val))
                        if pid == 0x010D and val > 0:
                            prop_score_limit = val
                        elif pid == 0x010E:
                            if mode == "snd" and val > team1_score:
                                if snd_active is not None:
                                    snd_active["endMs"] = t_ms
                                    snd_active["winnerTeam"] = 1
                                    snd_active["scoreAfter"] = [val, team2_score]
                                    snd_active["outcome"] = (
                                        "Bomb Detonated"
                                        if (bomb_planted and (t_ms - plant_ms) >= 35000)
                                        else "Elimination"
                                    )
                                    snd_rounds.append(snd_active)
                                    snd_active = None
                            team1_score = val
                        elif pid == 0x010F:
                            if mode == "snd" and val > team2_score:
                                if snd_active is not None:
                                    snd_active["endMs"] = t_ms
                                    snd_active["winnerTeam"] = 2
                                    snd_active["scoreAfter"] = [team1_score, val]
                                    snd_active["outcome"] = (
                                        "Bomb Defused"
                                        if bomb_planted
                                        else "Elimination"
                                    )
                                    snd_rounds.append(snd_active)
                                    snd_active = None
                            team2_score = val
                        elif pid == 0x0149:
                            team1_kills_prop = val
                        elif pid == 0x014A:
                            team2_kills_prop = val
                        elif pid == 0x0101 and mode == "snd":
                            if val > prev_timer + 10 and snd_active is None:
                                r_idx = len(snd_rounds) + 1
                                snd_active = {
                                    "index": r_idx,
                                    "label": f"R{r_idx}",
                                    "startMs": t_ms,
                                    "endMs": t_ms,
                                    "planted": False,
                                    "carrierEids": [],
                                }
                                bomb_planted = False
                                plant_ms = 0
                            elif val == 45 and prev_timer > 45 and prev_carrier != 0 and not bomb_planted:
                                bomb_planted = True
                                plant_ms = t_ms
                                if snd_active is not None:
                                    snd_active["planted"] = True
                                    snd_active["plantMs"] = t_ms
                            prev_timer = val
                        elif pid == 0x0104 and mode == "snd":
                            if val != 0 and snd_active is not None and val not in snd_active["carrierEids"]:
                                snd_active["carrierEids"].append(val)
                            prev_carrier = val

            elif op == 0x15 and len(sub) >= 25:
                oid, item_id = struct.unpack_from("<II", sub, 1)
                if item_id >= 10_000_000:
                    util_spawns.add(oid)

            elif op == 0x19 and len(sub) >= 37:
                util_detonations += 1

            elif op == 0x81 and len(sub) >= 21:
                drone_track_pts += 1

            elif op == 0x3E and len(sub) >= 176:
                eid = struct.unpack_from("<I", sub, 1)[0]
                slot = sub[6]
                loadout_slots.add((eid, slot))

            elif op == 0x7C and len(sub) >= 15:
                hill_idx = sub[1]
                ctrl = sub[6]
                current_hill_idx = hill_idx
                current_ctrl = ctrl
                if hill_idx < 255:
                    key = (hill_idx, ctrl)
                    if key != hp_last_key:
                        if not hp_segments or hp_segments[-1]["hillIndex"] != hill_idx:
                            if hp_segments:
                                hp_segments[-1]["endMs"] = t_ms
                            hp_segments.append(
                                {
                                    "index": len(hp_segments) + 1,
                                    "label": f"P{hill_idx + 1}",
                                    "hillIndex": hill_idx,
                                    "startMs": t_ms,
                                    "endMs": t_ms,
                                }
                            )
                        hp_last_key = key

        # Collect holding positions for Hardpoint centroids once per chunk
        if mode == "hardpoint" and current_hill_idx < 255 and current_ctrl in (1, 2):
            holding_team = 2 if current_ctrl == 1 else 1
            for eid, (px, _py, pz) in latest_pos_cm.items():
                # Match team via 0x04 or 0xdb->roster or wait: defer if needed, but 0x04 has most players
                team = eid_04[eid][0] if eid in eid_04 else None
                if team is None and eid in eid_db and eid_db[eid] in uid_to_roster:
                    team = uid_to_roster[eid_db[eid]]["team"]
                if team == holding_team:
                    hp_hold_samples.setdefault(current_hill_idx, []).append((px / 100.0, pz / 100.0))

    if off != stream_end:
        raise ReplayDecodeError(
            f"{path.name}: chunk stream ended at {off}, expected {stream_end}"
        )

    footer_word, final_ts_sec = struct.unpack_from("<If", data, stream_end)
    if final_ts_sec < last_chunk_ts - 1e-3:
        raise ReplayDecodeError(
            f"{path.name}: finalTimestampSec ({final_ts_sec}) < lastChunk ({last_chunk_ts})"
        )
    duration_ms = round(max(final_ts_sec, last_chunk_ts) * 1000)

    if hp_segments:
        hp_segments[-1]["endMs"] = duration_ms

    # Resolve Entity ID -> Roster Player bindings (exact 4-tier priority)
    eid_to_roster: dict[int, dict[str, Any]] = {}
    matched_uids: set[str] = set()

    # Priority 1: 0xdb eid -> uid (keeping f2.6 initial team!)
    for eid, uid in eid_db.items():
        if uid in uid_to_roster:
            eid_to_roster[eid] = uid_to_roster[uid]
            matched_uids.add(uid)

    # Priority 2: 0x04 (team, normalized ign)
    for eid, (team, ign) in eid_04.items():
        if eid in eid_to_roster or eid >= 20000:
            continue
        norm = normalize_ign(ign)
        for rec in roster:
            if rec["uid"] in matched_uids:
                continue
            if rec["team"] == team and normalize_ign(rec["ign"]) == norm:
                eid_to_roster[eid] = rec
                matched_uids.add(rec["uid"])
                break

    # Priority 3: Local POV omission fallback (10000..10015) -> unmatched active player
    unmatched_eids = sorted(e for e in active_eids if 10000 <= e <= 10015 and e not in eid_to_roster)
    unmatched_players = [
        rec for rec in roster if rec["uid"] not in matched_uids and rec["team"] in (1, 2)
    ]
    # Prefer matching recorder_uid first
    unmatched_players.sort(key=lambda r: (0 if r["uid"] == recorder_uid else 1, r["team"], r["slot"]))
    for eid, rec in zip(unmatched_eids, unmatched_players):
        eid_to_roster[eid] = rec
        matched_uids.add(rec["uid"])

    # Determine local POV eid and apply deferred 0x0e stats
    pov_eid: int | None = None
    for eid, rec in eid_to_roster.items():
        if rec["uid"] == recorder_uid:
            pov_eid = eid
            break
    if pov_eid is None and saw_0e and unmatched_eids:
        pov_eid = unmatched_eids[0]
    if pov_eid is not None:
        st = ensure_stats(pov_eid)
        for pid, val in deferred_0e:
            apply_prop(st, pid, val, only_if_zero=True)

    # Annotate S&D round atkTeam using bomb carrier initial f2.6 team & scoreLimit - 1 swap
    if mode == "snd":
        swap_after = (prop_score_limit - 1) if prop_score_limit > 1 else 8
        for idx, rnd in enumerate(snd_rounds):
            atk_team = 1 if ((idx // swap_after) % 2 == 0) else 2
            for ceid in rnd.get("carrierEids", []):
                if ceid in eid_to_roster:
                    atk_team = eid_to_roster[ceid]["team"]
                    break
            rnd["atkTeam"] = atk_team
            # Refine Bomb Detonated vs Elimination outcome using atkTeam
            if rnd.get("planted") and rnd.get("winnerTeam") == atk_team:
                dt = rnd["endMs"] - rnd.get("plantMs", rnd["endMs"])
                rnd["outcome"] = "Bomb Detonated" if dt >= 35000 else "Elimination"
            elif rnd.get("planted") and rnd.get("winnerTeam") != atk_team:
                rnd["outcome"] = "Bomb Defused"

    # Compute Hardpoint empirical hill centroids
    hills: list[dict[str, Any]] = []
    for h_idx in sorted(hp_hold_samples):
        pts = hp_hold_samples[h_idx]
        if pts:
            hills.append(
                {
                    "index": h_idx,
                    "label": f"P{h_idx + 1}",
                    "x": round(statistics.median(p[0] for p in pts), 2),
                    "z": round(statistics.median(p[1] for p in pts), 2),
                    "samples": len(pts),
                }
            )

    # Assemble players list
    players_out: list[dict[str, Any]] = []
    for eid, rec in sorted(eid_to_roster.items()):
        st = entity_stats.get(eid, {})
        players_out.append(
            {
                "uid": rec["uid"],
                "eid": eid,
                "ign": rec["ign"],
                "team": rec["team"],
                "slot": rec["slot"],
                "isSpectator": rec["isSpectator"],
                "isBot": False,
                "isPov": eid == pov_eid or rec["uid"] == recorder_uid,
                "stats": st,
            }
        )
    for eid in sorted(bot_eids):
        players_out.append(
            {
                "uid": f"bot-{eid}",
                "eid": eid,
                "ign": eid_04.get(eid, (2, f"Bot#{eid}"))[1],
                "team": eid_04.get(eid, (2, ""))[0],
                "slot": -1,
                "isSpectator": False,
                "isBot": True,
                "isPov": False,
                "stats": entity_stats.get(eid, {}),
            }
        )

    total_deaths_prop = sum(
        entity_stats.get(eid, {}).get("deaths", 0) for eid in entity_stats
    )
    bounds = (
        {
            "minX": round(min_x, 2),
            "maxX": round(max_x, 2),
            "minY": round(min_y, 2),
            "maxY": round(max_y, 2),
            "minZ": round(min_z, 2),
            "maxZ": round(max_z, 2),
        }
        if min_x != math.inf
        else None
    )

    pov_ign = next((p["ign"] for p in players_out if p["isPov"]), None)

    return {
        "file": path.name,
        "sizeBytes": total_len,
        "formatVersion": format_version,
        "region": region,
        "voiceUri": voice_uri,
        "mapId": map_id,
        "matchSessionId": match_session_id,
        "recorderUid": recorder_uid,
        "povIgn": pov_ign,
        "mode": mode,
        "modeEnum": mode_enum,
        "playlistTag": playlist_tag,
        "recordedAtMs": recorded_at_ms,
        "timeLimitSec": time_limit_sec,
        "scoreLimit": prop_score_limit,
        "tickConfig": tick_config,
        "chunkCount": chunk_count,
        "footerWord": footer_word,
        "durationMs": duration_ms,
        "finalScore": [team1_score, team2_score],
        "teamKillsProp": [team1_kills_prop, team2_kills_prop],
        "killEvents0x08": len(kills),
        "deathPropSum": total_deaths_prop,
        "humanPlayers": sum(1 for p in players_out if not p["isBot"] and not p["isSpectator"]),
        "spectators": sum(1 for p in players_out if p["isSpectator"]),
        "bots": sum(1 for p in players_out if p["isBot"]),
        "bounds": bounds,
        "hills": hills,
        "hardpointSegments": len(hp_segments),
        "sndRounds": snd_rounds,
        "utilitySpawns": len(util_spawns),
        "utilityDetonations": util_detonations,
        "droneTrackPoints": drone_track_pts,
        "loadoutPresets": len(loadout_slots),
        "players": players_out,
    }


def format_table(results: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    header = (
        f"{'File':<58} {'Mode':<10} {'Map':<10} {'Score':<9} "
        f"{'Kills':>5} {'Deaths':>6} {'Dur(s)':>7} {'POV IGN':<14} {'Footer':>10}"
    )
    lines.append(header)
    lines.append("-" * len(header))
    for r in results:
        score = f"{r['finalScore'][0]}-{r['finalScore'][1]}"
        dur_s = f"{r['durationMs'] / 1000.0:.1f}"
        pov = (r["povIgn"] or "-")[:14]
        fname = r["file"][:58]
        lines.append(
            f"{fname:<58} {r['mode']:<10} {r['mapId']:<10} {score:<9} "
            f"{r['killEvents0x08']:>5} {r['deathPropSum']:>6} {dur_s:>7} {pov:<14} {r['footerWord']:>10}"
        )
        b = r["bounds"]
        if b:
            lines.append(
                f"  roster: {r['humanPlayers']} players, {r['spectators']} spec, {r['bots']} bots | "
                f"bounds(m): X=[{b['minX']}, {b['maxX']}], Y=[{b['minY']}, {b['maxY']}], Z=[{b['minZ']}, {b['maxZ']}]"
            )
        if r["hills"]:
            hill_str = ", ".join(f"{h['label']}=({h['x']},{h['z']})" for h in r["hills"])
            lines.append(f"  hills ({r['hardpointSegments']} segs): {hill_str}")
        if r["sndRounds"]:
            rnd_str = ", ".join(
                f"{rd['label']}:ATK=T{rd['atkTeam']}->W=T{rd['winnerTeam']}({rd['outcome']})"
                for rd in r["sndRounds"]
            )
            lines.append(f"  rounds ({len(r['sndRounds'])}): {rnd_str}")
        lines.append(
            f"  utility: spawns={r['utilitySpawns']}, dets={r['utilityDetonations']}, "
            f"dronePts={r['droneTrackPoints']}, loadouts={r['loadoutPresets']}"
        )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Inspect CODM .bin replay file(s) offline."
    )
    parser.add_argument(
        "target",
        type=Path,
        help="Path to a .bin file or directory containing .bin files",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit full decoded metadata as JSON",
    )
    args = parser.parse_args()

    target: Path = args.target
    if not target.exists():
        print(f"Error: path does not exist: {target}", file=sys.stderr)
        return 1

    files = [target] if target.is_file() else sorted(target.glob("*.bin"))
    if not files:
        print(f"Error: no .bin files found in {target}", file=sys.stderr)
        return 1

    results: list[dict[str, Any]] = []
    for f in files:
        try:
            results.append(inspect_file(f))
        except ReplayDecodeError as exc:
            print(f"Decode error: {exc}", file=sys.stderr)
            return 1

    if args.json:
        print(json.dumps(results, indent=2, ensure_ascii=False))
    else:
        print(format_table(results))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
