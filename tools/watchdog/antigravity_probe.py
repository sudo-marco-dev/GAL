#!/usr/bin/env python3
"""
Read-only probe for Antigravity state on Windows.

Inspects:
  1. <antigravity_dir>/conversation_summaries.db (root + descendant subagent tree)
  2. <antigravity_dir>/conversations/<id>.db (latest step payloads / step_type=17 errors)
  3. <antigravity_dir>/brain/<id>/.system_generated/logs/transcript.jsonl (tail)
  4. Optional %APPDATA%/Antigravity/logs/* (recent cloudcode/ls-main/main quota errors)

Outputs a single JSON object on stdout. Never writes to any Antigravity file.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sqlite3
import sys
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any
from urllib.parse import unquote

QUOTA_PATTERNS = [
    re.compile(r"resource_exhausted", re.IGNORECASE),
    re.compile(r"quota.{0,40}(?:exceed|exhaust|limit|reach|reset|5h|resets)", re.IGNORECASE),
    re.compile(r"(?:exceed|exhaust|out of|hit|reached).{0,40}quota", re.IGNORECASE),
    re.compile(r"(?:http\s*429|status(?:\s*code)?[:=\s]+429|code\s*429)", re.IGNORECASE),
    re.compile(r"rate.?limit(?:ed| exceeded)?", re.IGNORECASE),
    re.compile(r"no capacity available", re.IGNORECASE),
    re.compile(r"too many requests", re.IGNORECASE),
    re.compile(r"(?:5h|usage)\s*limit\s*(?:reached|exceeded|hit)", re.IGNORECASE),
]


def match_quota_text(text: str) -> str | None:
    if not text:
        return None
    for pat in QUOTA_PATTERNS:
        m = pat.search(text)
        if m:
            start = max(0, m.start() - 40)
            end = min(len(text), m.end() + 80)
            return text[start:end].replace("\r", " ").replace("\n", " ").strip()
    return None


def normalize_workspace_name(workspace_path: str) -> str:
    return os.path.basename(os.path.normpath(workspace_path)).lower()


def uri_matches_workspace(workspace_uris_raw: str | None, workspace_path: str) -> bool:
    if not workspace_uris_raw:
        return False
    norm_ws = os.path.normpath(workspace_path).replace("\\", "/").lower().rstrip("/")
    ws_leaf = normalize_workspace_name(workspace_path)
    decoded = unquote(workspace_uris_raw).replace("\\", "/").lower()
    if norm_ws and norm_ws in decoded:
        return True
    if ws_leaf and f"/{ws_leaf}" in decoded:
        return True
    return False


def parse_iso_timestamp(ts_str: str | None) -> float | None:
    if not ts_str:
        return None
    try:
        cleaned = ts_str.strip()
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        # Python 3.11+ handles variable fractional seconds cleanly; clamp >6 fractional digits if needed
        m = re.match(r"^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$", cleaned)
        if m:
            base, frac, tz = m.groups()
            frac_str = f".{frac[:6]}" if frac else ""
            cleaned = f"{base}{frac_str}{tz}"
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return None


def read_tail_lines(path: str, max_bytes: int = 65536) -> list[str]:
    if not os.path.exists(path):
        return []
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
                data = f.read()
                nl = data.find(b"\n")
                if nl != -1:
                    data = data[nl + 1 :]
            else:
                data = f.read()
        return data.decode("utf-8", errors="ignore").splitlines()
    except Exception:
        return []


def file_mtime_epoch(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except Exception:
        return 0.0


def inspect_conversation_db_tail(db_path: str) -> dict[str, Any]:
    result: dict[str, Any] = {
        "latestStepIdx": None,
        "latestStepType": None,
        "latestStepStatus": None,
        "latestStepErrorText": None,
        "quotaEvidence": None,
    }
    if not os.path.exists(db_path):
        return result
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        rows = conn.execute(
            "SELECT idx, step_type, status, step_payload, error_details FROM steps ORDER BY idx DESC LIMIT 6"
        ).fetchall()
        conn.close()
    except Exception as exc:
        result["dbError"] = str(exc)
        return result

    if not rows:
        return result

    latest_idx, latest_type, latest_status, _, _ = rows[0]
    result["latestStepIdx"] = latest_idx
    result["latestStepType"] = latest_type
    result["latestStepStatus"] = latest_status

    # Only treat a quota error as unresolved if it appears at the tail without a newer successful step (type 15/132/101 done)
    # Specifically, walk from newest to oldest; stop if we hit a newer non-error PLANNER_RESPONSE (15) or GENERIC (132) that succeeded after the error.
    for idx, step_type, status, payload_blob, err_blob in rows:
        err_text = (err_blob or b"").decode("utf-8", errors="ignore")
        payload_text = (payload_blob or b"").decode("utf-8", errors="ignore")

        if step_type == 17:
            hit = match_quota_text(payload_text) or match_quota_text(err_text)
            if hit:
                result["quotaEvidence"] = f"step[{idx}](type=17): {hit}"
                result["latestStepErrorText"] = hit
                return result
        elif err_text:
            hit = match_quota_text(err_text)
            if hit:
                result["quotaEvidence"] = f"step[{idx}](error_details): {hit}"
                result["latestStepErrorText"] = hit
                return result

        # If we passed a newer successful planner response or tool execution without hitting a tail error, any older error recovered.
        if step_type in (15, 132) and status in (3, 5) and idx < latest_idx:
            break

    return result


def inspect_transcript_tail(transcript_path: str) -> dict[str, Any]:
    out: dict[str, Any] = {
        "exists": os.path.exists(transcript_path),
        "mtimeEpoch": file_mtime_epoch(transcript_path),
        "latestType": None,
        "latestStatus": None,
        "latestCreatedAtEpoch": None,
        "goalComplete": False,
        "goalCancelled": False,
        "latestPlannerDoneNoTools": False,
        "awaitingUserQuestion": False,
        "quotaEvidence": None,
    }
    lines = read_tail_lines(transcript_path)
    if not lines:
        return out

    parsed: list[dict[str, Any]] = []
    for raw in lines[-12:]:
        raw = raw.strip()
        if not raw:
            continue
        try:
            parsed.append(json.loads(raw))
        except Exception:
            continue

    if not parsed:
        return out

    last = parsed[-1]
    out["latestType"] = last.get("type")
    out["latestStatus"] = last.get("status")
    out["latestCreatedAtEpoch"] = parse_iso_timestamp(last.get("created_at"))

    # Check tail for ERROR_MESSAGE quota match or completed GOAL_COMPLETE
    for entry in reversed(parsed[-5:]):
        etype = entry.get("type")
        estatus = entry.get("status")
        content = entry.get("content") or ""
        if etype == "ERROR_MESSAGE":
            hit = match_quota_text(content)
            if hit:
                out["quotaEvidence"] = f"transcript[{entry.get('step_index')}]: {hit}"
                break
        if etype == "PLANNER_RESPONSE" and estatus == "DONE":
            tcalls = entry.get("tool_calls") or []
            if "<!-- GOAL_COMPLETE -->" in content:
                out["goalComplete"] = True
            if "<!-- GOAL_CANCELLED -->" in content:
                out["goalCancelled"] = True
            if not tcalls and entry is last:
                out["latestPlannerDoneNoTools"] = True
            if any(tc.get("name") == "ask_question" for tc in tcalls):
                out["awaitingUserQuestion"] = True
            break
        if etype == "GENERIC" and estatus == "DONE" and entry is not last:
            # Passed a completed tool execution step
            pass

    return out


def inspect_appdata_logs(
    appdata_logs_dir: str | None,
    max_age_seconds: float = 300.0,
    min_epoch: float = 0.0,
    now_epoch: float | None = None,
) -> str | None:
    if not appdata_logs_dir or appdata_logs_dir == "__NONE__" or not os.path.isdir(appdata_logs_dir):
        return None
    now = now_epoch if now_epoch is not None else time.time()
    candidates: list[str] = []

    for root_log in ("language_server.log", "main.log"):
        p = os.path.join(appdata_logs_dir, root_log)
        if os.path.isfile(p):
            candidates.append(p)

    try:
        subdirs = [
            os.path.join(appdata_logs_dir, d)
            for d in os.listdir(appdata_logs_dir)
            if os.path.isdir(os.path.join(appdata_logs_dir, d))
        ]
        subdirs.sort(key=lambda d: os.path.getmtime(d), reverse=True)
        if subdirs:
            latest_dir = subdirs[0]
            for name in ("cloudcode.log", "ls-main.log", "main.log"):
                p = os.path.join(latest_dir, name)
                if os.path.isfile(p):
                    candidates.append(p)
    except Exception:
        pass

    for path in candidates:
        mtime = file_mtime_epoch(path)
        if now - mtime > max_age_seconds:
            continue
        if min_epoch > 0 and mtime < (min_epoch - 5.0):
            continue
        for line in reversed(read_tail_lines(path, max_bytes=32768)[-40:]):
            low = line.lower()
            if any(marker in low for marker in ("error", "429", "resource_exhausted", "unavailable", "warn")):
                hit = match_quota_text(line)
                if hit:
                    return f"{os.path.basename(path)}: {hit}"
    return None


def run_probe(
    antigravity_dir: str,
    workspace_path: str,
    target_id: str = "auto",
    activity_window_sec: float = 60.0,
    appdata_logs_dir: str | None = None,
    now_epoch: float | None = None,
) -> dict[str, Any]:
    now = now_epoch if now_epoch is not None else time.time()
    summaries_db = os.path.join(antigravity_dir, "conversation_summaries.db")
    output: dict[str, Any] = {
        "ok": True,
        "summaryDbFound": os.path.exists(summaries_db),
        "targetConversationId": None,
        "targetTitle": None,
        "rootStatus": None,
        "rootNotFullyIdle": None,
        "rootStepCount": 0,
        "treeSize": 0,
        "activeConversationIds": [],
        "anyRunning": False,
        "recentAntigravityActivity": False,
        "recentActivityAgeSec": None,
        "quotaDetected": False,
        "quotaEvidence": None,
        "promptFinished": False,
        "finishKind": None,
        "awaitingUserQuestion": False,
        "fingerprint": "",
        "error": None,
    }

    if not os.path.exists(summaries_db):
        output["ok"] = False
        output["error"] = f"Missing {summaries_db}"
        return output

    try:
        conn = sqlite3.connect(f"file:{summaries_db}?mode=ro", uri=True, timeout=2.0)
        rows = conn.execute(
            """
            SELECT conversation_id, parent_conversation_id, status, not_fully_idle,
                   killed, step_count, last_modified_time, workspace_uris, title
            FROM conversation_summaries
            """
        ).fetchall()
        conn.close()
    except Exception as exc:
        output["ok"] = False
        output["error"] = f"Failed reading conversation_summaries.db: {exc}"
        return output

    by_id: dict[str, dict[str, Any]] = {}
    children_map: dict[str, list[str]] = {}
    for cid, pid, status, nfi, killed, steps, lmt, ws_uris, title in rows:
        rec = {
            "id": cid,
            "parentId": pid or "",
            "status": status or "",
            "notFullyIdle": int(nfi or 0),
            "killed": int(killed or 0),
            "stepCount": int(steps or 0),
            "lastModifiedTime": lmt or "",
            "lastModifiedEpoch": parse_iso_timestamp(lmt),
            "workspaceUris": ws_uris or "",
            "title": title or "",
        }
        by_id[cid] = rec
        if rec["parentId"]:
            children_map.setdefault(rec["parentId"], []).append(cid)

    def build_tree(root_cid: str) -> list[dict[str, Any]]:
        tree: list[dict[str, Any]] = []
        seen: set[str] = set()
        q: deque[str] = deque([root_cid])
        while q:
            cur = q.popleft()
            if cur in seen or cur not in by_id:
                continue
            seen.add(cur)
            node = by_id[cur]
            tree.append(node)
            for child_id in children_map.get(cur, []):
                child = by_id.get(child_id)
                if child and child["killed"] == 0:
                    q.append(child_id)
        return tree

    resolved_id: str | None = None
    if target_id and target_id.lower() != "auto":
        if target_id in by_id:
            resolved_id = target_id
    else:
        roots = [
            r
            for r in by_id.values()
            if not r["parentId"] and r["killed"] == 0 and uri_matches_workspace(r["workspaceUris"], workspace_path)
        ]
        if not roots:
            roots = [r for r in by_id.values() if not r["parentId"] and r["killed"] == 0]

        def root_sort_key(r: dict[str, Any]) -> tuple[int, float, int]:
            tree = build_tree(r["id"])
            is_live = 1 if any(n["status"] != "CASCADE_RUN_STATUS_IDLE" or n["notFullyIdle"] == 1 for n in tree) else 0
            lmt = max((n["lastModifiedEpoch"] or 0.0) for n in tree)
            return (is_live, lmt, r["stepCount"])

        if roots:
            roots.sort(key=root_sort_key, reverse=True)
            resolved_id = roots[0]["id"]

    if not resolved_id or resolved_id not in by_id:
        output["ok"] = False
        output["error"] = f"Target conversation '{target_id}' not found in conversation_summaries.db"
        return output

    root = by_id[resolved_id]
    tree = build_tree(resolved_id)

    output["targetConversationId"] = resolved_id
    output["targetTitle"] = root["title"]
    output["rootStatus"] = root["status"]
    output["rootNotFullyIdle"] = root["notFullyIdle"]
    output["rootStepCount"] = root["stepCount"]
    output["treeSize"] = len(tree)

    active_ids: list[str] = []
    newest_epoch = 0.0
    fp_parts: list[str] = []

    for node in tree:
        cid = node["id"]
        is_node_active = (node["status"] != "CASCADE_RUN_STATUS_IDLE") or (node["notFullyIdle"] == 1)
        if is_node_active:
            active_ids.append(cid)
        if node["lastModifiedEpoch"] and node["lastModifiedEpoch"] > newest_epoch:
            newest_epoch = node["lastModifiedEpoch"]

        conv_db = os.path.join(antigravity_dir, "conversations", f"{cid}.db")
        conv_wal = conv_db + "-wal"
        transcript = os.path.join(antigravity_dir, "brain", cid, ".system_generated", "logs", "transcript.jsonl")
        for path in (conv_db, conv_wal, transcript):
            mt = file_mtime_epoch(path)
            if mt > newest_epoch:
                newest_epoch = mt
        fp_parts.append(f"{cid}:{node['status']}:{node['notFullyIdle']}:{node['stepCount']}:{node['lastModifiedTime']}")

    output["activeConversationIds"] = active_ids
    output["anyRunning"] = len(active_ids) > 0
    output["fingerprint"] = "|".join(fp_parts)

    if newest_epoch > 0:
        age = max(0.0, now - newest_epoch)
        output["recentActivityAgeSec"] = round(age, 2)
        if age <= activity_window_sec:
            output["recentAntigravityActivity"] = True

    # Inspect root DB + transcript (and most recently modified child if root has no error)
    root_db = os.path.join(antigravity_dir, "conversations", f"{resolved_id}.db")
    root_transcript = os.path.join(antigravity_dir, "brain", resolved_id, ".system_generated", "logs", "transcript.jsonl")
    db_info = inspect_conversation_db_tail(root_db)
    tx_info = inspect_transcript_tail(root_transcript)

    quota_evidence = db_info.get("quotaEvidence") or tx_info.get("quotaEvidence")

    # Also check the newest non-killed descendant's DB/transcript if it crashed with quota error
    if not quota_evidence and len(tree) > 1:
        descendants = sorted(
            [n for n in tree if n["id"] != resolved_id],
            key=lambda n: n["lastModifiedEpoch"] or 0.0,
            reverse=True,
        )[:3]
        for child in descendants:
            cdb = os.path.join(antigravity_dir, "conversations", f"{child['id']}.db")
            ctx = os.path.join(antigravity_dir, "brain", child["id"], ".system_generated", "logs", "transcript.jsonl")
            cdbi = inspect_conversation_db_tail(cdb)
            ctxi = inspect_transcript_tail(ctx)
            quota_evidence = cdbi.get("quotaEvidence") or ctxi.get("quotaEvidence")
            if quota_evidence:
                quota_evidence = f"child[{child['id'][:8]}] {quota_evidence}"
                break

    if not quota_evidence and not output["anyRunning"]:
        app_quota = inspect_appdata_logs(
            appdata_logs_dir,
            max_age_seconds=300.0,
            min_epoch=newest_epoch,
            now_epoch=now,
        )
        if app_quota:
            quota_evidence = app_quota

    if quota_evidence:
        output["quotaDetected"] = True
        output["quotaEvidence"] = quota_evidence

    output["awaitingUserQuestion"] = bool(tx_info.get("awaitingUserQuestion"))

    if not output["anyRunning"] and not output["quotaDetected"] and root["stepCount"] > 0:
        if tx_info.get("goalComplete"):
            output["promptFinished"] = True
            output["finishKind"] = "goal_complete"
        elif tx_info.get("goalCancelled"):
            output["promptFinished"] = True
            output["finishKind"] = "goal_cancelled"
        elif tx_info.get("latestPlannerDoneNoTools"):
            output["promptFinished"] = True
            output["finishKind"] = "planner_done_idle"
        else:
            output["promptFinished"] = True
            output["finishKind"] = "cascade_idle"

    return output


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only Antigravity status/quota probe")
    parser.add_argument("--antigravity-dir", required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--target-id", default="auto")
    parser.add_argument("--window-sec", type=float, default=60.0)
    parser.add_argument("--appdata-logs-dir", default=os.path.expandvars(r"%APPDATA%\Antigravity\logs"))
    args = parser.parse_args()

    res = run_probe(
        antigravity_dir=args.antigravity_dir,
        workspace_path=args.workspace,
        target_id=args.target_id,
        activity_window_sec=args.window_sec,
        appdata_logs_dir=args.appdata_logs_dir,
    )
    sys.stdout.write(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
