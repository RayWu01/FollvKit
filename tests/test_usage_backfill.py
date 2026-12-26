"""Historical backfill: exact-evidence only, dry-run default, idempotent apply."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from follvkit import usage_backfill as backfill
from follvkit import usage_queries as q
from follvkit.usage_store import UsageStore

FIXTURES = Path(__file__).parent / "fixtures" / "dsh"
EXPECTED = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))
SESSION_KEY = "web-legacy-1"
STARTED = datetime.fromtimestamp(EXPECTED["turn_window_ms"][0] / 1000, tz=timezone.utc).isoformat()


def seed_record(store: UsageStore, **extra):
    record = {
        "id": "old-1", "task_id": "turn-old", "session": SESSION_KEY,
        "started_at": STARTED, "runtime": "dsh", "status": "completed",
        "duration_ms": 5000, "input_tokens": None, "output_tokens": None,
        "title": "内容生成任务", "trigger": "非操作",
    }
    record.update(extra)
    store.save(record)


def bind_native(sessions_dir: Path, session_key: str, native_id: str, runtime="dsh"):
    target = sessions_dir / "harness" / f"{hashlib.sha256(session_key.encode()).hexdigest()}.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"runtime": runtime, "native_id": native_id}), encoding="utf-8")


@pytest.fixture()
def env(tmp_path):
    store_path = tmp_path / "usage.sqlite3"
    sessions_dir = tmp_path / "_sessions"
    transcript_root = FIXTURES / "sessions"
    return {"store_path": store_path, "sessions_dir": sessions_dir,
            "transcript_root": transcript_root, "backup_dir": tmp_path / "backups"}


def test_plan_uses_native_session_and_time_window(env):
    store = UsageStore(env["store_path"])
    seed_record(store)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    assert len(plan["items"]) == 1
    item = plan["items"][0]
    expected = EXPECTED["first_two_turns"]
    assert item["request_count"] == expected["request_count"]
    assert item["input_tokens"] == expected["input_tokens"]
    assert item["output_tokens"] == expected["output_tokens"]
    assert item["resolved_model"] == expected["resolved_model"]


def test_missing_native_session_is_skipped_not_guessed(env):
    store = UsageStore(env["store_path"])
    seed_record(store)
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    assert plan["items"] == []
    assert plan["skipped"][0]["reason"] == "no_native_session"


def test_records_without_window_are_skipped(env):
    store = UsageStore(env["store_path"])
    seed_record(store, duration_ms=None)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    assert plan["skipped"][0]["reason"] == "no_execution_window"


def test_v2_rows_are_not_backfilled(env):
    store = UsageStore(env["store_path"])
    seed_record(store, v2_execution_id="exec-1")
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    assert plan["items"] == []


def test_apply_writes_backup_and_is_idempotent(env):
    store = UsageStore(env["store_path"])
    seed_record(store)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    applied = backfill.apply_plan(plan, backup_dir=env["backup_dir"])
    assert Path(applied["backup"]).is_file()
    assert applied["measurements"] == EXPECTED["first_two_turns"]["request_count"]

    loaded = store.load_range("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    # Legacy record stays the execution; no duplicate execution row is created.
    assert len(loaded["executions"]) == 1
    assert loaded["executions"][0]["execution_id"] == "legacy:old-1"
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == EXPECTED["first_two_turns"]["input_tokens"]
    # 用量完整指的是“已确认的计数完整”，与执行成功/失败是两件事。
    assert result["completeness"] == "complete"

    # Second apply replaces the same measurement ids instead of adding.
    plan2 = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                                transcript_root=env["transcript_root"])
    backfill.apply_plan(plan2, backup_dir=env["backup_dir"])
    loaded2 = store.load_range("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    assert len(loaded2["measurements"]) == len(loaded["measurements"])


def test_legacy_record_with_counts_is_not_overwritten(env):
    store = UsageStore(env["store_path"])
    seed_record(store, input_tokens=10, output_tokens=2)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    assert plan["items"] == []
    assert plan["skipped"][0]["reason"] == "legacy_counts_present"


def test_dry_run_never_writes(env):
    store = UsageStore(env["store_path"])
    seed_record(store)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    backfill.run_cli(store_path=env["store_path"], sessions_dir=env["sessions_dir"],
                     transcript_root=env["transcript_root"], apply=False,
                     backup_dir=env["backup_dir"])
    loaded = store.load_range("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    assert loaded["measurements"] == []
    assert not env["backup_dir"].exists()


def test_old_table_is_not_rewritten(env):
    store = UsageStore(env["store_path"])
    seed_record(store)
    bind_native(env["sessions_dir"], SESSION_KEY, EXPECTED["session_id"])
    before = store.query("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    plan = backfill.build_plan(env["store_path"], sessions_dir=env["sessions_dir"],
                               transcript_root=env["transcript_root"])
    backfill.apply_plan(plan, backup_dir=env["backup_dir"])
    after = store.query("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    assert before == after
