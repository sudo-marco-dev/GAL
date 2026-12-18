import json
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone

from antigravity_probe import run_probe


def make_fixture(tmpdir: str, summaries: list[tuple], root_steps: list[tuple], transcript_entries: list[dict], appdata_log_lines: list[str] | None = None) -> tuple[str, str, str]:
    agy_dir = os.path.join(tmpdir, "antigravity")
    ws_dir = os.path.join(tmpdir, "project NER")
    logs_dir = os.path.join(tmpdir, "appdata_logs", "20261218T120000")
    os.makedirs(os.path.join(agy_dir, "conversations"), exist_ok=True)
    os.makedirs(ws_dir, exist_ok=True)
    os.makedirs(logs_dir, exist_ok=True)

    sdb = os.path.join(agy_dir, "conversation_summaries.db")
    sc = sqlite3.connect(sdb)
    sc.execute(
        """
        CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            step_count INTEGER,
            last_modified_time TEXT,
            workspace_uris TEXT,
            title TEXT
        )
        """
    )
    sc.executemany("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", summaries)
    sc.commit()
    sc.close()

    if root_steps:
        root_id = summaries[0][0]
        cdb = os.path.join(agy_dir, "conversations", f"{root_id}.db")
        cc = sqlite3.connect(cdb)
        cc.execute(
            """
            CREATE TABLE steps (
                idx INTEGER PRIMARY KEY,
                step_type INTEGER,
                status INTEGER,
                step_payload BLOB,
                error_details BLOB
            )
            """
        )
        cc.executemany("INSERT INTO steps VALUES (?, ?, ?, ?, ?)", root_steps)
        cc.commit()
        cc.close()

    if transcript_entries:
        root_id = summaries[0][0]
        tdir = os.path.join(agy_dir, "brain", root_id, ".system_generated", "logs")
        os.makedirs(tdir, exist_ok=True)
        with open(os.path.join(tdir, "transcript.jsonl"), "w", encoding="utf-8") as f:
            for item in transcript_entries:
                f.write(json.dumps(item) + "\n")

    if appdata_log_lines:
        with open(os.path.join(logs_dir, "cloudcode.log"), "w", encoding="utf-8") as f:
            f.write("\n".join(appdata_log_lines) + "\n")

    return agy_dir, ws_dir, os.path.join(tmpdir, "appdata_logs")


class AntigravityProbeTests(unittest.TestCase):
    def test_running_parent_is_active(self):
        with tempfile.TemporaryDirectory() as tmp:
            now_iso = datetime.now(timezone.utc).isoformat()
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_RUNNING", 1, 0, 120, now_iso, '["file:///F:/project%20NER"]', "Main"),
                ],
                root_steps=[(1, 15, 3, b"ok", b"")],
                transcript_entries=[{"step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "Working"}],
            )
            res = run_probe(agy, ws, "auto", 60.0, logs)
            self.assertTrue(res["ok"])
            self.assertTrue(res["anyRunning"])
            self.assertFalse(res["promptFinished"])
            self.assertFalse(res["quotaDetected"])

    def test_idle_parent_with_running_child_stays_active(self):
        with tempfile.TemporaryDirectory() as tmp:
            now_iso = datetime.now(timezone.utc).isoformat()
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0, 120, now_iso, '["file:///F:/project%20NER"]', "Main"),
                    ("child-1", "root-1", "CASCADE_RUN_STATUS_RUNNING", 1, 0, 10, now_iso, "", "Subagent"),
                ],
                root_steps=[(1, 15, 3, b"ok", b"")],
                transcript_entries=[{"step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "Waiting"}],
            )
            res = run_probe(agy, ws, "root-1", 60.0, logs)
            self.assertTrue(res["anyRunning"])
            self.assertIn("child-1", res["activeConversationIds"])
            self.assertFalse(res["promptFinished"])

    def test_goal_complete_marks_prompt_finished(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_iso = "2026-12-18T01:00:00+00:00"
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0, 500, old_iso, '["file:///F:/project%20NER"]', "Main"),
                ],
                root_steps=[(500, 15, 3, b"Done", b"")],
                transcript_entries=[
                    {"step_index": 500, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "All done! <!-- GOAL_COMPLETE -->", "tool_calls": []}
                ],
            )
            res = run_probe(agy, ws, "auto", 60.0, logs, now_epoch=datetime(2026, 12, 18, 1, 5, 0, tzinfo=timezone.utc).timestamp())
            self.assertFalse(res["anyRunning"])
            self.assertTrue(res["promptFinished"])
            self.assertEqual(res["finishKind"], "goal_complete")
            self.assertFalse(res["quotaDetected"])

    def test_quota_error_step_triggers_quota_detected(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_iso = "2026-12-18T01:00:00+00:00"
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0, 501, old_iso, '["file:///F:/project%20NER"]', "Main"),
                ],
                root_steps=[
                    (500, 15, 3, b"Working on quota watchdog", b""),
                    (501, 17, 3, b"API error: HTTP 429 RESOURCE_EXHAUSTED: 5h quota exhausted, try again later", b""),
                ],
                transcript_entries=[
                    {"step_index": 500, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "Working on quota"},
                    {"step_index": 501, "type": "ERROR_MESSAGE", "status": "DONE", "content": ""},
                ],
            )
            res = run_probe(agy, ws, "root-1", 60.0, logs, now_epoch=datetime(2026, 12, 18, 1, 5, 0, tzinfo=timezone.utc).timestamp())
            self.assertFalse(res["anyRunning"])
            self.assertTrue(res["quotaDetected"])
            self.assertFalse(res["promptFinished"])
            self.assertIn("429", res["quotaEvidence"])

    def test_recovered_error_does_not_trigger_quota(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_iso = "2026-12-18T01:00:00+00:00"
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0, 503, old_iso, '["file:///F:/project%20NER"]', "Main"),
                ],
                root_steps=[
                    (500, 17, 3, b"HTTP 429 RESOURCE_EXHAUSTED transient", b""),
                    (501, 15, 3, b"Retried and succeeded", b""),
                    (502, 132, 3, b"Tool finished ok", b""),
                    (503, 15, 3, b"All tasks done", b""),
                ],
                transcript_entries=[
                    {"step_index": 503, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "All tasks done <!-- GOAL_COMPLETE -->", "tool_calls": []}
                ],
            )
            res = run_probe(agy, ws, "root-1", 60.0, logs, now_epoch=datetime(2026, 12, 18, 1, 5, 0, tzinfo=timezone.utc).timestamp())
            self.assertFalse(res["quotaDetected"])
            self.assertTrue(res["promptFinished"])
            self.assertEqual(res["finishKind"], "goal_complete")

    def test_appdata_log_429_triggers_when_idle_and_recent(self):
        with tempfile.TemporaryDirectory() as tmp:
            import time
            now_epoch = time.time()
            old_iso = datetime.fromtimestamp(now_epoch - 120.0, tz=timezone.utc).isoformat()
            agy, ws, logs = make_fixture(
                tmp,
                summaries=[
                    ("root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0, 100, old_iso, '["file:///F:/project%20NER"]', "Main"),
                ],
                root_steps=[(100, 15, 3, b"working", b"")],
                transcript_entries=[{"step_index": 100, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "working"}],
                appdata_log_lines=["[error] HTTP 429 RESOURCE_EXHAUSTED: 5h quota exhausted"],
            )
            res = run_probe(agy, ws, "root-1", 30.0, logs, now_epoch=now_epoch)
            self.assertTrue(res["quotaDetected"])
            self.assertIn("cloudcode.log", res["quotaEvidence"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
