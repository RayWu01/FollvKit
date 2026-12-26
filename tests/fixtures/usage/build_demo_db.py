"""Build temporary usage ledgers for browser acceptance.

These are DEMO databases under /tmp, clearly flagged through FOLLVKIT_USAGE_DEMO.
Nothing here is ever written into the real outputs/_usage ledger.

Run: .venv/bin/python tests/fixtures/usage/build_demo_db.py /tmp/follvkit-usage-demo
"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from follvkit.usage_models import UsageExecution, UsageMeasurement, UsageTaskContext
from follvkit.usage_store import UsageStore

NOW = datetime.now(timezone.utc)
OLD_TASK_ID = "demo-task-30"


def legacy(store: UsageStore, index: int, *, title="内容生成任务", tokens=None):
    started = NOW - timedelta(days=index % 6, minutes=index * 7)
    record = {
        "id": f"legacy-{index:02d}", "task_id": f"turn-legacy-{index:02d}",
        "session": f"web-legacy-{index:02d}", "started_at": started.isoformat(),
        "runtime": "dsh", "status": "completed", "duration_ms": 42000,
        "persona": "ai-everyday", "title": title,
        "trigger": "用户操作" if index % 3 else "非交互任务",
        "input_tokens": None, "output_tokens": None,
        "contexts": [{"source": "上下文范围", "detail": "由执行引擎管理"}],
    }
    if tokens is not None:
        record["input_tokens"], record["output_tokens"] = tokens
    store.save(record)


def task(store: UsageStore, index: int, *, operation, label, title, trigger="user",
         status="completed", runtime="dsh", requests=1, tokens=(1200, 240),
         model="deepseek/deepseek-v4.1-flash", provider="cmdcode", snapshot=None,
         days_ago=None):
    started = NOW - timedelta(days=(index % 6 if days_ago is None else days_ago),
                              minutes=index * 11)
    task_id = f"demo-task-{index:02d}"
    context = UsageTaskContext(
        task_id=task_id, operation=operation, object_ref=f"demo:{task_id}",
        object_title=title, source_kind=operation if operation in ("chat", "breakdown", "skill", "profile") else "other",
        source_id=task_id, trigger=trigger, operation_label=label).to_dict()
    execution_id = f"demo-exec-{index:02d}"
    execution = UsageExecution(
        execution_id=execution_id, task_id=task_id, runtime=runtime,
        started_at=started.isoformat(), finished_at=(started + timedelta(seconds=39)).isoformat(),
        duration_ms=39000, execution_status=status, status_source="task_ledger",
        requested_model=model, resolved_model=model if provider else None,
        model_source="response" if provider else "config",
        provider_id=provider or None, provider_label=provider or None,
        provider_source="response" if provider else "unknown",
        context_refs=[
            {"source": "账号画像", "detail": "ai-everyday", "status": "business_provided"},
            {"source": "历史对话", "detail": "6 条消息", "status": "business_provided"},
            {"source": "上下文范围", "detail": "由执行引擎管理，内部工具与完整上下文不可见",
             "status": "not_captured"},
        ]).to_dict()
    measurements = []
    for step in range(requests):
        measurements.append(UsageMeasurement(
            measurement_id=f"{execution_id}-r{step}", execution_id=execution_id,
            scope="request", source="local_transcript", source_version="session.v4",
            observed_at=(started + timedelta(seconds=step * 5)).isoformat(),
            upstream_request_id=f"resp_demo_{index:02d}_{step}",
            input_tokens=tokens[0] + step * 100, output_tokens=tokens[1],
            cached_input_tokens=steps_cache(step, tokens[0]),
            aggregation_role="canonical", usage_status="complete",
            label=f"请求 1.{step + 1}",
            detail={"turn": 1, "step": step + 1, "request_kind": "message"},
        ).to_dict())
    if snapshot is not None:
        measurements.append(UsageMeasurement(
            measurement_id=f"{execution_id}-snapshot", execution_id=execution_id,
            scope="session_snapshot", source="runtime_event", aggregation_role="snapshot",
            usage_status="snapshot_only", input_tokens=snapshot[0], output_tokens=snapshot[1],
            label="会话累计快照", missing_reason="session_cumulative_only").to_dict())
    store.write_bundle(task=context, execution=execution, measurements=measurements)
    return task_id


def steps_cache(step: int, input_tokens: int) -> int | None:
    if step == 0:
        return None
    return min(input_tokens // 2, 5000 * step)


def retry_task(store: UsageStore, index: int, *, operation, label, title):
    """A second execution of an existing task, linked through retry_of."""
    started = NOW - timedelta(days=1, minutes=index * 3)  # after the original
    task_id = f"demo-task-{index:02d}"
    context = UsageTaskContext(
        task_id=task_id, operation=operation, object_ref=f"demo:{task_id}",
        object_title=title, source_kind=operation, source_id=task_id,
        trigger="user", operation_label=label).to_dict()
    execution_id = f"demo-exec-{index:02d}-retry"
    execution = UsageExecution(
        execution_id=execution_id, task_id=task_id, runtime="dsh",
        started_at=started.isoformat(), finished_at=(started + timedelta(seconds=18)).isoformat(),
        duration_ms=18000, execution_status="completed", status_source="task_ledger",
        requested_model="deepseek/deepseek-v4.1-flash",
        resolved_model="deepseek/deepseek-v4.1-flash", model_source="response",
        provider_id="cmdcode", provider_label="cmdcode", provider_source="response",
        retry_of=f"demo-exec-{index:02d}",
        context_refs=[{"source": "上下文范围", "detail": "由执行引擎管理",
                       "status": "not_captured"}]).to_dict()
    measurements = [UsageMeasurement(
        measurement_id=f"{execution_id}-r0", execution_id=execution_id,
        scope="request", source="local_transcript", source_version="session.v4",
        observed_at=started.isoformat(), upstream_request_id="resp_demo_retry",
        input_tokens=5200, output_tokens=900, aggregation_role="canonical",
        usage_status="complete", label="请求 1.1").to_dict()]
    store.write_bundle(task=context, execution=execution, measurements=measurements)


def unknown_retry(store: UsageStore, index: int, *, operation, label, title):
    """A second attempt whose usage could not be read: task becomes partial."""
    started = NOW - timedelta(hours=2)
    task_id = f"demo-task-{index:02d}"
    context = UsageTaskContext(
        task_id=task_id, operation=operation, object_ref=f"demo:{task_id}",
        object_title=title, source_kind="skill", source_id=task_id,
        trigger="user", operation_label=label).to_dict()
    execution_id = f"demo-exec-{index:02d}-unknown"
    execution = UsageExecution(
        execution_id=execution_id, task_id=task_id, runtime="dsh",
        started_at=started.isoformat(), finished_at=(started + timedelta(seconds=9)).isoformat(),
        duration_ms=9000, execution_status="completed", status_source="task_ledger",
        context_refs=[{"source": "上下文范围", "detail": "由执行引擎管理",
                       "status": "not_captured"}]).to_dict()
    measurement = UsageMeasurement(
        measurement_id=f"{execution_id}-r0", execution_id=execution_id,
        scope="request", source="local_transcript", source_version="session.v4",
        observed_at=started.isoformat(), aggregation_role="canonical",
        usage_status="unknown", missing_reason="request_usage_absent").to_dict()
    store.write_bundle(task=context, execution=execution, measurements=[measurement])


def build_unknown(directory: Path):
    path = directory / "unknown.sqlite3"
    store = UsageStore(path)
    for index in range(19):
        legacy(store, index, title="爆款拆解" if index % 7 == 0 else "内容生成任务")
    return path


def build_partial(directory: Path):
    path = directory / "partial.sqlite3"
    store = UsageStore(path)
    task(store, 0, operation="breakdown", label="爆款拆解", title="一条小红书爆款拆解案例",
         requests=4, days_ago=2)
    retry_task(store, 0, operation="breakdown", label="爆款拆解", title="一条小红书爆款拆解案例")
    task(store, 1, operation="profile", label="完善画像", title="ai-everyday", trigger="retry", requests=2,
         tokens=(900, 120))
    task(store, 2, operation="skill", label="执行技能", title="skill-content-writer", requests=3,
         tokens=(2100, 800))
    # A second attempt without readable usage makes this task "部分已知".
    unknown_retry(store, 2, operation="skill", label="执行技能", title="skill-content-writer")
    # A retry of task 0 keeps both attempts under one task.
    task(store, 3, operation="breakdown", label="爆款拆解", title="一条小红书爆款拆解案例",
         status="failed", requests=1, tokens=(400, 60))
    for index in range(4, 10):
        legacy(store, index)
    task(store, 10, operation="chat", label="对话", title="", runtime="codex",
         model="", provider=None, requests=0, snapshot=(10000, 1000))
    # Only a configured model name is known for this one: never shown as confirmed.
    task(store, 11, operation="chat", label="对话", title="", model="configured/model-x",
         provider=None, requests=1, tokens=(800, 100))
    # Older than the default seven days: the list needs a manual range change,
    # but a deep link must open it directly.
    task(store, 30, operation="breakdown", label="爆款拆解",
         title="二十天前的爆款拆解", requests=2, tokens=(7000, 1200), days_ago=20)
    return path


def build_empty(directory: Path):
    path = directory / "empty.sqlite3"
    UsageStore(path)  # schema only, no rows
    return path


def build_pagination(directory: Path):
    path = directory / "pagination.sqlite3"
    store = UsageStore(path)
    for index in range(60):
        task(store, 100 + index, operation="chat", label="对话",
             title=f"第 {index + 1} 个分页任务", requests=1, tokens=(100 + index, 10 + index))
    return path


def build_complete(directory: Path):
    path = directory / "complete.sqlite3"
    store = UsageStore(path)
    task(store, 0, operation="breakdown", label="爆款拆解", title="营养均衡的错觉：体检报告打脸", requests=4,
         tokens=(11832, 526))
    task(store, 1, operation="chat", label="对话", title="把这条爆款改成口播稿", requests=3, tokens=(6400, 1500))
    task(store, 2, operation="skill", label="执行技能", title="skill-image-card", requests=2, tokens=(3200, 900))
    task(store, 3, operation="profile", label="完善画像", title="ai-everyday", requests=5, tokens=(9100, 2100))
    return path


if __name__ == "__main__":
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/follvkit-usage-demo")
    target.mkdir(parents=True, exist_ok=True)
    print(build_unknown(target))
    print(build_partial(target))
    print(build_complete(target))
    print(build_empty(target))
    print(build_pagination(target))
