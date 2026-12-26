"""History compatibility: legacy rows stay readable and are never rewritten."""
from __future__ import annotations

import json

import pytest

from follvkit import usage_queries as q
from follvkit.usage_store import UsageStore, project_legacy_record


def legacy_store(tmp_path, records):
    store = UsageStore(tmp_path / "usage.sqlite3")
    for record in records:
        store.save(record)
    return store


def base_record(**extra):
    value = {
        "id": "old-record-1",
        "task_id": "turn-old-1",
        "session": "web-old-1",
        "started_at": "2026-12-09T05:47:27.277844+00:00",
        "runtime": "dsh",
        "provider": "dsh",
        "provider_id": "dsh",
        "model": "引擎默认模型（未返回名称）",
        "persona": None,
        "title": "内容生成任务",
        "stage": "对话与内容生成",
        "trigger": "非交互任务",
        "scope": "turn",
        "status": "completed",
        "precision": "unknown",
        "duration_ms": 5000,
        "input_tokens": None,
        "output_tokens": None,
        "cached_tokens": None,
        "contexts": [{"source": "上下文范围", "detail": "由执行引擎管理"}],
    }
    value.update(extra)
    return value


def test_placeholder_model_and_engine_provider_are_not_fabricated():
    execution, task = project_legacy_record(base_record())
    assert execution["requested_model"] is None
    assert execution["model_source"] == "unknown"
    assert execution["provider_id"] is None
    assert execution["provider_source"] == "unknown"
    assert execution["runtime"] == "dsh"
    assert q.provider_identity(execution)["id"] is None


def test_legacy_task_id_is_preserved():
    execution, task = project_legacy_record(base_record())
    assert execution["task_id"] == "turn-old-1"
    assert task["task_id"] == "turn-old-1"


def test_breakdown_title_maps_to_breakdown_operation():
    execution, task = project_legacy_record(base_record(session="bdlab-abc", title="爆款拆解"))
    assert task["operation"] == "breakdown"
    assert execution["runtime"] == "dsh"


def test_non_interactive_is_not_assumed_scheduled():
    execution, task = project_legacy_record(base_record())
    assert task["trigger"] == "unknown"
    assert q.TRIGGER_LABELS[task["trigger"]] == "来源未记录"


def test_legacy_running_is_result_unknown_not_completed():
    execution, task = project_legacy_record(base_record(status="running"))
    assert execution["execution_status"] == "result_unknown"
    assert execution["status_source"] == "legacy"


def test_legacy_null_counts_stay_null():
    # Projection itself must not turn null into zero.
    execution, _ = project_legacy_record(base_record(input_tokens=None, output_tokens=None))
    assert execution["execution_status"] == "completed"
    from follvkit.usage_store import project_legacy_measurement
    assert project_legacy_measurement(base_record()) is None


def test_legacy_real_zero_is_projected_as_zero():
    from follvkit.usage_store import project_legacy_measurement
    measurement = project_legacy_measurement(base_record(input_tokens=0, output_tokens=0))
    assert measurement is not None
    assert measurement["input_tokens"] == 0
    assert measurement["output_tokens"] == 0


def test_precision_flag_is_not_proof():
    from follvkit.usage_store import project_legacy_measurement
    # A legacy row claiming "actual" but carrying nulls must stay unknown.
    assert project_legacy_measurement(base_record(precision="actual")) is None


def test_v2_rows_are_not_projected_again():
    execution, task = project_legacy_record(base_record(v2_execution_id="exec-1"))
    assert execution is None and task is None


def test_load_range_keeps_legacy_executions_unknown(tmp_path):
    store = legacy_store(tmp_path, [base_record()])
    loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
    assert len(loaded["executions"]) == 1
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["execution_count"] == 1
    assert result["metrics"]["input_tokens"]["known_value"] is None
    assert result["completeness"] == "none"
    assert loaded["executions"][0]["execution_id"] == "legacy:old-record-1"


def test_legacy_counted_row_is_projected_as_measurement(tmp_path):
    store = legacy_store(tmp_path, [base_record(input_tokens=100, output_tokens=20)])
    loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
    result = q.summarize(loaded["executions"], loaded["measurements"], loaded["tasks"])
    assert result["metrics"]["input_tokens"]["known_value"] == 100
    assert result["completeness"] == "complete"


def test_v2_row_skips_projection_but_old_api_still_reads_it(tmp_path):
    store = UsageStore(tmp_path / "usage.sqlite3")
    store.save(base_record(v2_execution_id="exec-1", id="new-row"))
    loaded = store.load_range("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
    assert loaded["executions"] == []
    rows = store.query("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")
    assert len(rows) == 1


def test_deep_link_to_legacy_task(tmp_path):
    store = legacy_store(tmp_path, [base_record()])
    loaded = store.load_task("turn-old-1")
    assert loaded is not None
    assert loaded["task"]["task_id"] == "turn-old-1"
    assert loaded["executions"][0]["execution_id"] == "legacy:old-record-1"


def test_deleted_task_link_is_readable_and_not_looping(tmp_path):
    store = legacy_store(tmp_path, [base_record()])
    assert store.load_task("deleted-task") is None


def test_load_range_respects_half_open_boundaries(tmp_path):
    store = legacy_store(tmp_path, [base_record(started_at="2026-12-09T00:00:00+00:00")])
    assert len(store.load_range("2026-12-09T00:00:00+00:00",
                                "2026-12-10T00:00:00+00:00")["executions"]) == 1
    assert store.load_range("2026-12-10T00:00:00+00:00",
                             "2026-12-11T00:00:00+00:00")["executions"] == []


def test_schema_is_additive_and_old_records_survive(tmp_path):
    store = UsageStore(tmp_path / "usage.sqlite3")
    store.save(base_record())
    db = store.connect()
    try:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        db.close()
    assert {"records", "usage_tasks", "usage_executions", "usage_measurements", "usage_meta"} <= tables
    assert len(store.query("2026-12-01T00:00:00+00:00", "2026-12-31T00:00:00+00:00")) == 1


def test_backfilled_route_upgrades_legacy_model_identity():
    from follvkit.usage_models import UsageMeasurement

    execution, _ = project_legacy_record(base_record())
    measurement = UsageMeasurement(
        measurement_id="m1", execution_id="legacy:old-record-1", scope="request",
        source="local_transcript", input_tokens=100, output_tokens=20,
        aggregation_role="canonical", usage_status="complete",
        detail={"turn": 1, "step": 1, "route": {"provider": "cmdcode", "model": "deepseek-flash"}},
    ).to_dict()
    annotated = q.annotate_executions([execution], [measurement], {})
    assert annotated[0]["resolved_model"] == "deepseek-flash"
    assert annotated[0]["model_source"] == "response"
    assert annotated[0]["provider_id"] == "cmdcode"
    identity = q.model_identity(annotated[0])
    assert identity["confirmed"] is True


def test_configured_model_is_not_overridden_by_route_evidence():
    execution, _ = project_legacy_record(base_record(model="configured/model"))
    annotated = q.annotate_executions([execution], [], {})
    assert annotated[0]["model_source"] == "config"
    assert q.model_identity(annotated[0])["confirmed"] is False
