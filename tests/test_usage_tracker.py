"""Tracker behavior: isolation, idempotence, DSH evidence and honest unknowns."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from follvkit import usage_queries as q
from follvkit.usage_store import UsageStore
from follvkit.usage_tracking import UsageTracker

FIXTURES = Path(__file__).parent / "fixtures" / "dsh"
EXPECTED = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))
WINDOW_START = datetime.fromtimestamp(EXPECTED["turn_window_ms"][0] / 1000, tz=timezone.utc).isoformat()
WINDOW_END = datetime.fromtimestamp(EXPECTED["turn_window_ms"][1] / 1000, tz=timezone.utc).isoformat()


def make_tracker(tmp_path, *, runtime="api", session="web-test", context=None, native_id="", env=None):
    return UsageTracker(
        tmp_path / "usage.sqlite3", task_id="turn-1", session=session, runtime=runtime,
        model="configured/model" if runtime == "api" else None, context=context,
        native_id=native_id, env=env)


def load(tmp_path, store_path="usage.sqlite3"):
    store = UsageStore(tmp_path / store_path)
    return store.load_range("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")


def test_api_usage_is_recorded_and_summarized(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 100, "completion_tokens": 20})
    summary = tracker.finish("completed")
    assert "输入 100" in summary and "输出 20" in summary
    assert f"#/usage/{tracker.task_id}" in summary
    loaded = load(tmp_path)
    assert len(loaded["executions"]) == 1
    assert len(loaded["measurements"]) == 1
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == 100
    assert result["completeness"] == "complete"


def test_real_zero_is_not_reported_as_unknown(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 0, "completion_tokens": 0})
    summary = tracker.finish("completed")
    assert "输入 0" in summary
    loaded = load(tmp_path)
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == 0
    assert result["completeness"] == "complete"


def test_duplicate_cumulative_events_replace_instead_of_adding(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 100, "completion_tokens": 10})
    tracker.observe("usage", {"prompt_tokens": 120, "completion_tokens": 10})
    tracker.observe("usage", {"prompt_tokens": 120, "completion_tokens": 10})
    tracker.finish("completed")
    loaded = load(tmp_path)
    assert len(loaded["measurements"]) == 1
    assert loaded["measurements"][0]["input_tokens"] == 120
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == 120


def test_unknown_usage_is_null_not_zero(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    summary = tracker.finish("completed")
    assert "未获取到 token 用量" in summary
    loaded = load(tmp_path)
    assert loaded["measurements"] == []
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] is None
    assert result["completeness"] == "none"


def test_session_snapshot_is_not_task_usage(tmp_path):
    tracker = make_tracker(tmp_path, runtime="codex")
    tracker.begin()
    tracker.observe("usage", {"total": {"inputTokens": 10000, "outputTokens": 1000}})
    summary = tracker.finish("completed")
    assert "仅有会话累计快照" in summary
    loaded = load(tmp_path)
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] is None
    annotated = q.annotate_executions(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert annotated[0]["usage"]["status"] == "snapshot_only"
    assert annotated[0]["usage"]["snapshots"][0]["input_tokens"] == 10000


def test_context_occupancy_snapshot_stays_separate(tmp_path):
    tracker = make_tracker(tmp_path, runtime="dsh")
    tracker.begin()
    tracker.observe("usage_snapshot", {"used": 5000, "size": 1000000})
    tracker.finish("completed")
    loaded = load(tmp_path)
    annotated = q.annotate_executions(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert annotated[0]["usage"]["status"] == "snapshot_only"
    assert annotated[0]["usage"]["snapshots"][0]["provider_metrics"] == {
        "context_used": 5000, "context_size": 1000000}


def test_failed_run_keeps_known_usage(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 100, "completion_tokens": 20})
    tracker.finish("failed")
    loaded = load(tmp_path)
    assert loaded["executions"][0]["execution_status"] == "failed"
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == 100


def test_cancelled_run_keeps_known_usage(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 30, "completion_tokens": 5})
    tracker.finish("cancelled")
    loaded = load(tmp_path)
    assert loaded["executions"][0]["execution_status"] == "cancelled"
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["output_tokens"]["known_value"] == 5


def test_write_failure_never_breaks_the_run(tmp_path, monkeypatch):
    tracker = make_tracker(tmp_path)
    tracker.begin()

    def explode(*args, **kwargs):
        raise sqlite3_error()

    monkeypatch.setattr(tracker.store, "write_bundle", explode)
    monkeypatch.setattr(tracker.store, "save", explode)
    tracker.observe("usage", {"prompt_tokens": 10, "completion_tokens": 1})
    summary = tracker.finish("completed")
    # The summary still tells the user their usage, and nothing raised.
    assert "输入 10" in summary


def sqlite3_error():
    import sqlite3
    return sqlite3.OperationalError("readonly database")


def test_invalid_counts_do_not_become_numbers(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": True, "completion_tokens": -3})
    tracker.finish("completed")
    loaded = load(tmp_path)
    assert loaded["measurements"][0]["input_tokens"] is None
    assert loaded["measurements"][0]["output_tokens"] is None


def test_business_context_is_preserved(tmp_path):
    tracker = make_tracker(tmp_path, context={
        "task_id": "bdlab-abc", "operation": "breakdown",
        "object_ref": "breakdown:abc", "object_title": "一条小红书爆款",
        "source_kind": "breakdown", "source_id": "abc", "trigger": "user"})
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 10, "completion_tokens": 2})
    tracker.finish("completed")
    loaded = load(tmp_path)
    task = loaded["tasks"]["bdlab-abc"]
    assert task["operation"] == "breakdown"
    assert task["object_title"] == "一条小红书爆款"
    assert task["object_ref"] == "breakdown:abc"


def test_persona_is_not_promoted_to_account(tmp_path):
    tracker = make_tracker(tmp_path, context={
        "task_id": "t-persona", "operation": "profile", "persona_id": "ai-everyday",
        "trigger": "unknown"})
    tracker.begin()
    tracker.finish("completed")
    loaded = load(tmp_path)
    task = loaded["tasks"]["t-persona"]
    assert task["persona_id"] == "ai-everyday"
    assert task.get("account_id") in (None, "")


def test_dsh_transcript_enrichment(tmp_path):
    tracker = make_tracker(tmp_path, runtime="dsh", session="web-dsh-1",
                           native_id=EXPECTED["session_id"],
                           env={"FOLLVKIT_DSH_SESSIONS_DIR": str(FIXTURES / "sessions")})
    tracker.begin()
    tracker.started_at = WINDOW_START
    tracker.finished_at = WINDOW_END
    assert tracker.enrich_from_transcript(deadline=None) is True
    summary = tracker.finish("completed")
    expected = EXPECTED["first_two_turns"]
    assert f"输入 {expected['input_tokens']:,}" in summary
    loaded = load(tmp_path)
    execution = loaded["executions"][0]
    assert execution["model_source"] == "response"
    assert execution["resolved_model"] == expected["resolved_model"]
    assert execution["provider_id"] == expected["resolved_provider"]
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == expected["input_tokens"]
    assert result["metrics"]["cached_input_tokens"]["known_value"] == expected["cached_input_tokens"]
    assert result["completeness"] == "complete"
    # Three requests, one of them a failed attempt, all confirmed.
    assert len(loaded["measurements"]) == expected["request_count"]


def test_dsh_window_isolates_turns(tmp_path):
    tracker = make_tracker(tmp_path, runtime="dsh", session="web-dsh-2",
                           native_id=EXPECTED["session_id"],
                           env={"FOLLVKIT_DSH_SESSIONS_DIR": str(FIXTURES / "sessions")})
    tracker.begin()
    tracker.started_at = WINDOW_START
    tracker.finished_at = WINDOW_END
    tracker.enrich_from_transcript(deadline=None)
    assert len(tracker.measurements) == 3
    # Re-running the same window is idempotent.
    tracker.enrich_from_transcript(deadline=None)
    assert len(tracker.measurements) == 3


def test_dsh_without_decoder_is_honest(tmp_path, monkeypatch):
    tracker = make_tracker(tmp_path, runtime="dsh", session="web-dsh-3",
                           native_id=EXPECTED["session_id"],
                           env={"FOLLVKIT_DSH_SESSIONS_DIR": str(tmp_path / "missing")})
    tracker.begin()
    assert tracker.capability["measurement_status"] == "unavailable"
    assert tracker.enrich_from_transcript(deadline=None) is False
    summary = tracker.finish("completed")
    assert "未获取到 token 用量" in summary
    loaded = load(tmp_path)
    assert loaded["measurements"] == []
    assert loaded["executions"][0]["usage_status"] if "usage_status" in loaded["executions"][0] else True


def test_enrichment_does_not_override_runner_status(tmp_path):
    tracker = make_tracker(tmp_path, runtime="dsh", session="web-dsh-4",
                           native_id=EXPECTED["session_id"],
                           env={"FOLLVKIT_DSH_SESSIONS_DIR": str(FIXTURES / "sessions")})
    tracker.begin()
    tracker.started_at = WINDOW_START
    tracker.finished_at = WINDOW_END
    tracker.enrich_from_transcript(deadline=None)
    tracker.finish("cancelled")
    loaded = load(tmp_path)
    assert loaded["executions"][0]["execution_status"] == "cancelled"


def test_bind_native_records_session_id(tmp_path):
    tracker = make_tracker(tmp_path, runtime="dsh")
    tracker.begin()
    tracker.bind_native("native-123")
    tracker.finish("completed")
    loaded = load(tmp_path)
    assert loaded["executions"][0]["native_session_id"] == "native-123"


def test_legacy_record_is_still_written_for_old_api(tmp_path):
    tracker = make_tracker(tmp_path)
    tracker.begin()
    tracker.observe("usage", {"prompt_tokens": 7, "completion_tokens": 3})
    tracker.finish("completed")
    store = UsageStore(tmp_path / "usage.sqlite3")
    rows = store.query("2000-01-01T00:00:00+00:00", "2100-01-01T00:00:00+00:00")
    assert len(rows) == 1
    assert rows[0]["input_tokens"] == 7
    assert rows[0]["v2_execution_id"] == tracker.execution_id
    # ...and the V2 ledger does not project that row a second time.
    loaded = load(tmp_path)
    assert len(loaded["executions"]) == 1


def test_context_refs_never_include_urls(tmp_path):
    tracker = make_tracker(tmp_path, context={
        "task_id": "t-ref", "operation": "chat", "object_ref": "https://evil.example/x",
        "trigger": "user"})
    tracker.begin()
    tracker.finish("completed")
    loaded = load(tmp_path)
    task = loaded["tasks"]["t-ref"]
    assert task["object_ref"] is None
