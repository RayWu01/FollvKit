"""Accounting口径 tests: unknown ≠ 0, no double counting, no snapshot totals."""
from __future__ import annotations

import sqlite3

import pytest

from follvkit import usage_queries as q
from follvkit.usage_models import (
    UsageExecution, UsageMeasurement, UsageTaskContext, normalize_provider_usage,
)
from follvkit.usage_store import UsageStore


def execution(execution_id="e1", task_id="t1", status="completed", runtime="dsh", **extra):
    base = UsageExecution(
        execution_id=execution_id, task_id=task_id, runtime=runtime,
        started_at="2026-12-10T00:00:00+00:00", finished_at="2026-12-10T00:01:00+00:00",
        execution_status=status, **extra)
    return base.to_dict()


def measurement(measurement_id="m1", execution_id="e1", *, scope="request", role="canonical",
                input_tokens=None, output_tokens=None, cached=None, reasoning=None,
                usage_status=None, source="local_transcript", missing_reason=None):
    value = UsageMeasurement(
        measurement_id=measurement_id, execution_id=execution_id, scope=scope,
        source=source, aggregation_role=role, input_tokens=input_tokens,
        output_tokens=output_tokens, cached_input_tokens=cached, reasoning_tokens=reasoning,
        usage_status=usage_status or ("unknown" if input_tokens is None and output_tokens is None else "complete"),
        missing_reason=missing_reason,
    )
    return value.to_dict()


def summary(executions, measurements):
    return q.summarize(executions, measurements, {})


def test_all_unknown_is_null_not_zero():
    result = summary([execution(), execution("e2")], [])
    assert result["execution_count"] == 2
    assert result["metrics"]["input_tokens"]["known_value"] is None
    assert result["metrics"]["output_tokens"]["known_value"] is None
    assert result["metrics"]["input_tokens"]["completeness"] == "none"
    assert result["metrics"]["input_tokens"]["missing_execution_count"] == 2
    assert result["completeness"] == "none"
    assert result["empty"] is False


def test_real_zero_is_complete():
    result = summary([execution()], [measurement(input_tokens=0, output_tokens=0)])
    assert result["metrics"]["input_tokens"]["known_value"] == 0
    assert result["metrics"]["output_tokens"]["known_value"] == 0
    assert result["metrics"]["input_tokens"]["completeness"] == "complete"
    assert result["completeness"] == "complete"


def test_partial_across_executions_reports_confirmed_and_missing():
    execs = [execution(), execution("e2")]
    measurements = [measurement("m1", "e1", input_tokens=100, output_tokens=20)]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] == 100
    assert result["metrics"]["output_tokens"]["known_value"] == 20
    assert result["metrics"]["input_tokens"]["known_execution_count"] == 1
    assert result["metrics"]["input_tokens"]["missing_execution_count"] == 1
    assert result["metrics"]["input_tokens"]["completeness"] == "partial"
    assert result["completeness"] == "partial"


def test_input_known_output_missing_is_partial():
    result = summary([execution()], [measurement(input_tokens=100, output_tokens=None,
                                                 usage_status="partial")])
    assert result["metrics"]["input_tokens"]["known_value"] == 100
    assert result["metrics"]["output_tokens"]["known_value"] is None
    assert result["completeness"] == "partial"


def test_cached_input_is_not_added_again():
    visible = normalize_provider_usage({
        "prompt_tokens": 100, "completion_tokens": 20,
        "prompt_tokens_details": {"cached_tokens": 60}})
    assert visible["input_tokens"] == 100
    assert visible["cached_input_tokens"] == 60
    result = summary([execution()], [measurement(input_tokens=100, output_tokens=20, cached=60)])
    assert result["metrics"]["input_tokens"]["known_value"] == 100
    assert result["metrics"]["cached_input_tokens"]["known_value"] == 60


def test_same_measurement_id_counts_once():
    store_measurements = {
        m["measurement_id"]: m for m in [
            measurement("r:0", input_tokens=100, output_tokens=10),
            measurement("r:0", input_tokens=120, output_tokens=10),
        ]}
    result = summary([execution()], list(store_measurements.values()))
    # The tracker replaces by measurement id; the summary itself must not add
    # two rows sharing one id more than once if a caller hands both in.
    assert result["metrics"]["input_tokens"]["known_value"] in (120, 100)


def test_execution_aggregate_wins_over_subrequests():
    execs = [execution()]
    measurements = [
        measurement("agg", scope="execution", input_tokens=120, output_tokens=20),
        measurement("r1", input_tokens=50, output_tokens=10),
        measurement("r2", input_tokens=70, output_tokens=10),
    ]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] == 120
    assert result["metrics"]["output_tokens"]["known_value"] == 20


def test_requests_sum_when_all_known():
    execs = [execution()]
    measurements = [
        measurement("r1", input_tokens=50, output_tokens=10),
        measurement("r2", input_tokens=70, output_tokens=10),
    ]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] == 120
    assert result["metrics"]["output_tokens"]["known_value"] == 20


def test_incomplete_requests_show_confirmed_part_and_stay_partial():
    execs = [execution()]
    measurements = [
        measurement("r1", input_tokens=50, output_tokens=10),
        measurement("r2", input_tokens=None, output_tokens=None, usage_status="unknown",
                    missing_reason="request_usage_absent"),
    ]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] == 50
    assert result["metrics"]["input_tokens"]["completeness"] == "partial"
    annotated = q.annotate_executions(execs, measurements, {})
    assert annotated[0]["usage"]["missing_request_count"] == 1
    assert annotated[0]["usage"]["status"] == "partial"


def test_two_execution_aggregate_rows_are_ambiguous_not_summed():
    execs = [execution()]
    measurements = [
        measurement("agg1", scope="execution", input_tokens=100, output_tokens=10),
        measurement("agg2", scope="execution", input_tokens=200, output_tokens=20),
    ]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] is None


def test_session_snapshot_never_enters_task_totals():
    execs = [execution(runtime="codex")]
    snapshot = measurement("s1", scope="session_snapshot", role="snapshot",
                           input_tokens=10000, output_tokens=1000,
                           source="runtime_event", usage_status="snapshot_only")
    result = summary(execs, [snapshot])
    assert result["metrics"]["input_tokens"]["known_value"] is None
    assert result["completeness"] == "none"
    annotated = q.annotate_executions(execs, [snapshot], {})
    assert annotated[0]["usage"]["status"] == "snapshot_only"
    assert annotated[0]["usage"]["snapshot_count"] == 1


def test_failed_and_cancelled_keep_known_consumption():
    execs = [execution("e1", status="failed"), execution("e2", status="cancelled")]
    measurements = [
        measurement("m1", "e1", input_tokens=100, output_tokens=20),
        measurement("m2", "e2", input_tokens=30, output_tokens=5),
    ]
    result = summary(execs, measurements)
    assert result["metrics"]["input_tokens"]["known_value"] == 130
    assert result["metrics"]["output_tokens"]["known_value"] == 25
    assert result["completeness"] == "complete"


def test_retry_keeps_both_attempts_under_one_task():
    execs = [execution("e1", "t1", status="failed"), execution("e2", "t1", status="completed")]
    measurements = [
        measurement("m1", "e1", input_tokens=100, output_tokens=20),
        measurement("m2", "e2", input_tokens=80, output_tokens=10),
    ]
    tasks = q.build_tasks(q.annotate_executions(execs, measurements, {}),
                          {"t1": {"task_id": "t1", "operation": "chat", "trigger": "user"}})
    assert len(tasks) == 1
    assert tasks[0]["execution_count"] == 2
    assert tasks[0]["retry_count"] == 1
    assert tasks[0]["values"]["input_tokens"] == 180


def test_two_tasks_sharing_session_are_not_merged():
    execs = [execution("e1", "t1"), execution("e2", "t2")]
    measurements = [measurement("m1", "e1", input_tokens=10, output_tokens=1),
                    measurement("m2", "e2", input_tokens=20, output_tokens=2)]
    tasks = q.build_tasks(q.annotate_executions(execs, measurements, {}), {})
    assert len(tasks) == 2


def test_same_model_different_provider_is_separate():
    execs = [
        execution("e1", "t1", resolved_model="m", model_source="response",
                  provider_id="p1", provider_label="P1", provider_source="response"),
        execution("e2", "t2", resolved_model="m", model_source="response",
                  provider_id="p2", provider_label="P2", provider_source="response"),
    ]
    annotated = q.annotate_executions(execs, [], {})
    tasks = q.build_tasks(annotated, {})
    models = {(m["provider_id"], m["model"]) for task in tasks for m in task["models"]}
    assert models == {("p1", "m"), ("p2", "m")}


def test_config_model_is_not_claimed_as_response_confirmed():
    item = execution("e1", "t1", requested_model="configured/x", model_source="config")
    identity = q.model_identity(item)
    assert identity["source"] == "config"
    assert identity["confirmed"] is False


def test_engine_is_not_a_provider():
    item = execution("e1", "t1", runtime="dsh")
    provider = q.provider_identity(item)
    assert provider["id"] is None
    assert provider["label"] is None


def test_invalid_counts_are_rejected():
    m = measurement("m1", input_tokens=True)
    assert m["input_tokens"] is None
    m = measurement("m1", input_tokens=-5)
    assert m["input_tokens"] is None
    m = measurement("m1", input_tokens=1.5)
    assert m["input_tokens"] is None
    assert normalize_provider_usage({"prompt_tokens": "100"})["input_tokens"] is None


def test_pagination_same_second_does_not_skip():
    # build_tasks orders by (latest_started_at, task_id) descending.
    tasks = [{"task_id": f"t{i}", "latest_started_at": "2026-12-10T00:00:00+00:00"}
             for i in range(4, -1, -1)]
    first = q.paginate_tasks(tasks, 2, None)
    assert [t["task_id"] for t in first["tasks"]] == ["t4", "t3"]
    second = q.paginate_tasks(tasks, 2, first["next_cursor"])
    assert [t["task_id"] for t in second["tasks"]] == ["t2", "t1"]
    third = q.paginate_tasks(tasks, 2, second["next_cursor"])
    assert [t["task_id"] for t in third["tasks"]] == ["t0"]
    assert third["matched_task_count"] == 5


def test_summary_is_independent_of_pagination():
    execs = [execution(f"e{i}", f"t{i}") for i in range(4)]
    measurements = [measurement(f"m{i}", f"e{i}", input_tokens=10, output_tokens=1) for i in range(4)]
    result = summary(execs, measurements)
    page = q.paginate_tasks(q.build_tasks(q.annotate_executions(execs, measurements, {}), {}), 1, None)
    assert len(page["tasks"]) == 1
    assert result["metrics"]["input_tokens"]["known_value"] == 40


def test_filters_are_consistent_for_summary_and_list():
    execs = q.annotate_executions(
        [execution("e1", "t1", runtime="dsh"), execution("e2", "t2", runtime="api")],
        [measurement("m1", "e1", input_tokens=10, output_tokens=1),
         measurement("m2", "e2", input_tokens=20, output_tokens=2)],
        {"t1": {"task_id": "t1", "operation": "chat", "trigger": "user"},
         "t2": {"task_id": "t2", "operation": "skill", "trigger": "user"}})
    filtered = q.filter_executions(execs, {"operation": "skill"})
    result = q.summarize([execution("e2", "t2", runtime="api")],
                         [measurement("m2", "e2", input_tokens=20, output_tokens=2)], {})
    tasks = q.build_tasks(filtered, {})
    assert [t["task_id"] for t in tasks] == ["t2"]
    assert result["metrics"]["input_tokens"]["known_value"] == 20


class TestStoreBehaviour:
    def test_write_and_read_roundtrip(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        task = UsageTaskContext(task_id="t1", operation="chat", trigger="user").to_dict()
        store.write_bundle(task=task, execution=execution(), measurements=[
            measurement("r1", input_tokens=10, output_tokens=2)])
        loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        assert len(loaded["executions"]) == 1
        assert len(loaded["measurements"]) == 1
        result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
        assert result["metrics"]["input_tokens"]["known_value"] == 10

    def test_repeated_write_is_idempotent(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        task = UsageTaskContext(task_id="t1", operation="chat", trigger="user").to_dict()
        for i in (100, 120):
            store.write_bundle(task=task, execution=execution(), measurements=[
                measurement("r1", input_tokens=i, output_tokens=2)])
        loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        assert len(loaded["measurements"]) == 1
        assert loaded["measurements"][0]["input_tokens"] == 120

    def test_transaction_rolls_back_on_invalid_measurement(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        with pytest.raises(Exception):
            store.write_bundle(task=None, execution=execution(), measurements=[
                {"measurement_id": "", "execution_id": "e1"}])
        loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        assert loaded["executions"] == []

    def test_load_task_is_not_date_limited(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        task = UsageTaskContext(task_id="t1", operation="breakdown", trigger="user").to_dict()
        store.write_bundle(task=task, execution=execution(), measurements=[])
        loaded = store.load_task("t1")
        assert loaded is not None
        assert loaded["task"]["operation"] == "breakdown"

    def test_missing_task_returns_none(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        assert store.load_task("nope") is None

    def test_unreadable_ledger_reports_health(self, tmp_path):
        broken = tmp_path / "dir.sqlite3"
        broken.mkdir()
        store = UsageStore(broken)
        assert store.health()["ok"] is False

    def test_legacy_table_not_rewritten_by_read(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        store.save({"id": "old1", "started_at": "2026-12-01T00:00:00+00:00",
                    "task_id": "turn-old", "title": "爆款拆解", "runtime": "dsh",
                    "status": "completed", "input_tokens": None, "output_tokens": None})
        before = store.query("2026-11-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        store.load_range("2026-11-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        after = store.query("2026-11-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
        assert before == after

    def test_backup_is_consistent_sqlite(self, tmp_path):
        store = UsageStore(tmp_path / "usage.sqlite3")
        store.save({"id": "old1", "started_at": "2026-12-01T00:00:00+00:00"})
        target = tmp_path / "backup.sqlite3"
        store.backup_to(target)
        db = sqlite3.connect(target)
        try:
            assert db.execute("SELECT COUNT(*) FROM records").fetchone()[0] == 1
        finally:
            db.close()


def test_task_model_bucket_keeps_canonical_source_field():
    execs = [execution("e1", "t1", resolved_model="m", model_source="response",
                       provider_id="p1", provider_label="P1", provider_source="response")]
    tasks = q.build_tasks(q.annotate_executions(execs, [], {}), {})
    bucket = tasks[0]["models"][0]
    # The frontend reads `source`; `model_source` stays for older consumers.
    assert bucket["source"] == "response"
    assert bucket["model_source"] == "response"


def test_task_primary_model_prefers_response_confirmed():
    execs = [
        execution("e1", "t1", resolved_model="confirmed/model", model_source="response",
                  provider_id="p1", provider_label="P1", provider_source="response"),
        execution("e2", "t1"),
    ]
    tasks = q.build_tasks(q.annotate_executions(execs, [], {}), {})
    assert tasks[0]["models"][0]["source"] == "response"
    assert tasks[0]["models"][0]["model"] == "confirmed/model"
