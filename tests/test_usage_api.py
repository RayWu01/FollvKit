"""Usage V2 API contract: range validation, filters, pagination, deep links."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import web.app as web
from follvkit.usage_models import UsageExecution, UsageMeasurement, UsageTaskContext
from follvkit.usage_store import UsageStore

LOCAL = "http://localhost:7860"
START = "2026-12-01T00:00:00+00:00"
END = "2026-12-31T00:00:00+00:00"


@pytest.fixture(autouse=True)
def isolated_usage_store(tmp_path, monkeypatch):
    outputs = tmp_path / "outputs"
    outputs.mkdir(parents=True, exist_ok=True)
    monkeypatch.delenv("FOLLVKIT_USAGE_DB", raising=False)
    monkeypatch.delenv("FOLLVKIT_USAGE_DEMO", raising=False)
    monkeypatch.setattr(web, "OUTPUTS_DIR", outputs)
    monkeypatch.setattr(web, "BREAKDOWNS_LAB_FILE", outputs / "_breakdowns_lab.json")
    monkeypatch.setattr(web, "SCHEDULE_FILE", outputs / "_schedule.json")
    monkeypatch.setattr(web._usage_api, "_STORE_PROVIDER", web._usage_db_path)
    return outputs


@pytest.fixture()
def client():
    with TestClient(web.app, base_url=LOCAL, headers={"Origin": LOCAL}) as test_client:
        yield test_client


def store() -> UsageStore:
    return UsageStore(web.OUTPUTS_DIR / "_usage" / "usage.sqlite3")


def seed(*, task_id="t1", execution_id="e1", operation="chat", trigger="user", status="completed",
         runtime="dsh", input_tokens=100, output_tokens=20, requested_model=None,
         resolved_model=None, provider_id=None, provider_source="unknown",
         started_at=START, object_title=None, parent_task_id=None, measurements=None,
         snapshot=None):
    task = UsageTaskContext(
        task_id=task_id, operation=operation, trigger=trigger, object_title=object_title,
        parent_task_id=parent_task_id).to_dict()
    execution = UsageExecution(
        execution_id=execution_id, task_id=task_id, runtime=runtime, started_at=started_at,
        finished_at=started_at, execution_status=status, status_source="task_ledger",
        requested_model=requested_model, resolved_model=resolved_model,
        model_source=("response" if resolved_model else
                      "config" if requested_model else "unknown"),
        provider_id=provider_id, provider_label=provider_id, provider_source=provider_source,
    ).to_dict()
    if measurements is None:
        measurements = []
        if input_tokens is not None or output_tokens is not None:
            measurements.append(UsageMeasurement(
                measurement_id=f"m-{execution_id}", execution_id=execution_id,
                scope="request", source="local_transcript", input_tokens=input_tokens,
                output_tokens=output_tokens, aggregation_role="canonical",
                usage_status="complete" if input_tokens is not None and output_tokens is not None else "partial",
            ).to_dict())
    if snapshot is not None:
        measurements.append(UsageMeasurement(
            measurement_id=f"s-{execution_id}", execution_id=execution_id,
            scope="session_snapshot", source="runtime_event", aggregation_role="snapshot",
            usage_status="snapshot_only", input_tokens=snapshot[0], output_tokens=snapshot[1],
        ).to_dict())
    store().write_bundle(task=task, execution=execution, measurements=measurements)


def test_summary_empty_range(client):
    response = client.get("/api/usage/v2/summary", params={"start": START, "end": END})
    assert response.status_code == 200
    body = response.json()
    assert body["summary"]["execution_count"] == 0
    assert body["summary"]["empty"] is True
    assert body["coverage"]["state"] == "empty"


def test_summary_all_unknown_is_not_zero(client):
    seed(input_tokens=None, output_tokens=None)
    body = client.get("/api/usage/v2/summary", params={"start": START, "end": END}).json()
    assert body["summary"]["metrics"]["input_tokens"]["known_value"] is None
    assert body["summary"]["completeness"] == "none"
    assert "尚未获取到 token 用量" in body["coverage"]["message"]


def test_summary_partial_reports_missing_count(client):
    seed(task_id="t1", execution_id="e1", input_tokens=100, output_tokens=20)
    seed(task_id="t2", execution_id="e2", input_tokens=None, output_tokens=None)
    body = client.get("/api/usage/v2/summary", params={"start": START, "end": END}).json()
    metrics = body["summary"]["metrics"]
    assert metrics["input_tokens"]["known_value"] == 100
    assert metrics["output_tokens"]["known_value"] == 20
    assert metrics["input_tokens"]["missing_execution_count"] == 1
    assert "另有 1 次未完整计入" in body["coverage"]["message"]


def test_summary_real_zero_is_complete(client):
    seed(input_tokens=0, output_tokens=0)
    body = client.get("/api/usage/v2/summary", params={"start": START, "end": END}).json()
    assert body["summary"]["metrics"]["input_tokens"]["known_value"] == 0
    assert body["summary"]["completeness"] == "complete"


def test_snapshot_not_in_summary(client):
    seed(input_tokens=None, output_tokens=None, runtime="codex", snapshot=(10000, 1000))
    body = client.get("/api/usage/v2/summary", params={"start": START, "end": END}).json()
    assert body["summary"]["metrics"]["input_tokens"]["known_value"] is None
    assert body["summary"]["usage_status_counts"]["snapshot_only"] == 1


def test_invalid_range_rejected(client):
    assert client.get("/api/usage/v2/summary",
                      params={"start": "2026-12-10", "end": END}).status_code == 400
    assert client.get("/api/usage/v2/summary",
                      params={"start": END, "end": START}).status_code == 400
    too_long = (datetime.fromisoformat(START) + timedelta(days=400)).isoformat()
    assert client.get("/api/usage/v2/summary",
                      params={"start": START, "end": too_long}).status_code == 400


def test_invalid_limit_and_cursor(client):
    assert client.get("/api/usage/v2/tasks",
                      params={"start": START, "end": END, "limit": 0}).status_code == 422
    assert client.get("/api/usage/v2/tasks",
                      params={"start": START, "end": END, "limit": 1000}).status_code == 422
    assert client.get("/api/usage/v2/tasks",
                      params={"start": START, "end": END, "cursor": "!!"}).status_code == 400


def test_invalid_filter_value(client):
    response = client.get("/api/usage/v2/tasks",
                          params={"start": START, "end": END, "operation": "nope"})
    assert response.status_code == 400


def test_pagination_keeps_summary_over_whole_range(client):
    for index in range(5):
        seed(task_id=f"t{index}", execution_id=f"e{index}",
             started_at=f"2026-12-0{index + 1}T00:00:00+00:00",
             input_tokens=10, output_tokens=1)
    first = client.get("/api/usage/v2/tasks",
                       params={"start": START, "end": END, "limit": 2}).json()
    assert len(first["tasks"]) == 2
    assert first["matched_task_count"] == 5
    assert first["summary"]["metrics"]["input_tokens"]["known_value"] == 50
    second = client.get("/api/usage/v2/tasks", params={
        "start": START, "end": END, "limit": 2, "cursor": first["next_cursor"]}).json()
    assert second["summary"]["metrics"]["input_tokens"]["known_value"] == 50
    seen = {t["task_id"] for t in first["tasks"]} | {t["task_id"] for t in second["tasks"]}
    assert len(seen) == 4


def test_filters_apply_to_list_and_summary(client):
    seed(task_id="t1", execution_id="e1", operation="chat", input_tokens=10, output_tokens=1)
    seed(task_id="t2", execution_id="e2", operation="skill", input_tokens=20, output_tokens=2)
    body = client.get("/api/usage/v2/tasks",
                      params={"start": START, "end": END, "operation": "skill"}).json()
    assert [t["task_id"] for t in body["tasks"]] == ["t2"]
    assert body["summary"]["metrics"]["input_tokens"]["known_value"] == 20


def test_query_searches_task_title_only(client):
    seed(task_id="t1", execution_id="e1", object_title="一条小红书爆款")
    seed(task_id="t2", execution_id="e2", object_title="另一个任务")
    body = client.get("/api/usage/v2/tasks",
                      params={"start": START, "end": END, "query": "小红书"}).json()
    assert [t["task_id"] for t in body["tasks"]] == ["t1"]


def test_detail_deep_link_outside_range(client):
    seed(started_at="2020-01-01T00:00:00+00:00")
    response = client.get("/api/usage/v2/tasks/t1")
    assert response.status_code == 200
    assert response.json()["task"]["task_id"] == "t1"


def test_detail_unknown_task_404(client):
    assert client.get("/api/usage/v2/tasks/does-not-exist").status_code == 404


def test_detail_exposes_models_measurements_and_snapshots(client):
    seed(requested_model="configured/model", resolved_model="confirmed/model",
         provider_id="provider-a", provider_source="response", snapshot=(5000, 500))
    body = client.get("/api/usage/v2/tasks/t1").json()
    execution = body["executions"][0]
    assert execution["model"]["source"] == "response"
    assert execution["provider"]["id"] == "provider-a"
    assert execution["usage"]["values"]["input_tokens"] == 100
    assert body["snapshots"][0]["input_tokens"] == 5000


def test_detail_original_task_availability(client):
    seed(task_id="parent", execution_id="e0")
    seed(task_id="child", execution_id="e1", parent_task_id="parent")
    body = client.get("/api/usage/v2/tasks/child").json()
    assert body["original_task"]["available"] is True
    assert body["original_task"]["href"] == "#/usage/parent"


def test_detail_original_task_deleted(client):
    seed(task_id="child", execution_id="e1", parent_task_id="gone")
    body = client.get("/api/usage/v2/tasks/child").json()
    assert body["original_task"]["available"] is False
    assert body["original_task"]["href"] is None


def test_store_failure_returns_503(client, tmp_path):
    broken = tmp_path / "broken.sqlite3"
    broken.mkdir()
    original = web._usage_api._STORE_PROVIDER
    web._usage_api.configure(lambda: broken)
    try:
        assert client.get("/api/usage/v2/summary",
                          params={"start": START, "end": END}).status_code == 503
        assert client.get("/api/usage/v2/tasks/t1").status_code == 503
    finally:
        web._usage_api.configure(original)


def test_capabilities_are_honest(client):
    body = client.get("/api/usage/v2/capabilities").json()
    dsh = body["runtimes"]["dsh"]
    assert dsh["measurement"] in ("request", "unknown")
    assert "limits" in dsh
    codex = body["runtimes"]["codex"]
    assert codex["measurement"] == "session_snapshot"
    assert codex["measurement_status"] == "snapshot_only"


def test_legacy_api_still_works(client):
    store().save({"id": "old", "started_at": START, "input_tokens": 5, "output_tokens": 1})
    response = client.get("/api/usage", params={"start": START, "end": END})
    assert response.status_code == 200
    assert response.json()["records"]


def test_no_prompt_or_secret_in_payload(client):
    seed(object_title="对象标题")
    body = client.get("/api/usage/v2/tasks/t1").json()
    dumped = str(body)
    assert "prompt" not in dumped.lower()
    assert "authorization" not in dumped.lower()


def test_usage_status_filter_matches_task_display_status(client):
    # One task, two attempts: one confirmed, one unknown -> task is partial.
    seed(task_id="t1", execution_id="e1", input_tokens=100, output_tokens=20,
         started_at="2026-12-02T00:00:00+00:00")
    seed(task_id="t1", execution_id="e2", input_tokens=None, output_tokens=None,
         started_at="2026-12-03T00:00:00+00:00")
    partial = client.get("/api/usage/v2/tasks",
                         params={"start": START, "end": END, "usage_status": "partial"}).json()
    assert [t["task_id"] for t in partial["tasks"]] == ["t1"]
    complete = client.get("/api/usage/v2/tasks",
                          params={"start": START, "end": END, "usage_status": "complete"}).json()
    assert complete["tasks"] == []
    assert complete["summary"]["execution_count"] == 0


def test_retry_task_keeps_failure_note(client):
    seed(task_id="t1", execution_id="e1", status="failed",
         started_at="2026-12-02T00:00:00+00:00")
    seed(task_id="t1", execution_id="e2", status="completed",
         started_at="2026-12-03T00:00:00+00:00")
    body = client.get("/api/usage/v2/tasks", params={"start": START, "end": END}).json()
    task = body["tasks"][0]
    assert task["execution_count"] == 2
    assert task["failed_count"] == 1
