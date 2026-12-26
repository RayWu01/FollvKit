"""Usage V2 query API.

Mounted on the existing FastAPI app, so the app's local-access/Host policy and
CORS middleware keep applying.  The legacy ``/api/usage`` route stays untouched
for older consumers.
"""
from __future__ import annotations

import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query

from follvkit import usage_capabilities
from follvkit import usage_queries as queries
from follvkit.usage_models import (
    EXECUTION_STATUS_LABELS, TRIGGER_LABELS, USAGE_STATUS_LABELS,
    OPERATION_LABELS, TRIGGERS, USAGE_STATUSES, OPERATIONS,
)
from follvkit.usage_store import UsageStore

router = APIRouter(prefix="/api/usage/v2")

def _default_store_path() -> Path:
    override = (os.environ.get("FOLLVKIT_USAGE_DB") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path(__file__).resolve().parents[1] / "outputs" / "_usage" / "usage.sqlite3"


_STORE_PROVIDER = _default_store_path

_MISSING_REASON_LABELS = {
    "usage_not_reported": "当前接入未提供本次执行的 token 用量",
    "legacy_not_captured": "旧记录建立时未采集用量，可用 follvkit usage backfill 从原生会话补齐",
    "session_cumulative_only": "执行引擎只提供会话累计值，不能拆成单次任务消耗",
    "context_occupancy_only": "执行引擎只提供上下文占用，不等于本任务消耗",
    "request_usage_absent": "部分请求未携带用量",
    "zstd_decoder_missing": "当前环境缺少读取 DSH 本地会话记录的解码器",
    "session_store_not_found": "未找到 DSH 本地会话目录",
    "session_log_not_found": "DSH 会话记录不存在（可能已清理）",
    "session_format_unsupported": "DSH 会话记录版本超出当前支持范围",
    "session_log_unreadable": "DSH 会话记录无权读取",
    "corrupt_log": "DSH 会话记录损坏",
    "no_native_session": "该执行未记录原生会话，无法核对用量",
    "no_turn_in_window": "会话记录中没有落在此次执行时间窗内的轮次",
    "turn_end_unknown": "运行时未给出可确认的结束事件",
}


def configure(provider) -> None:
    """Let the host app resolve the ledger at request time (test isolation)."""
    global _STORE_PROVIDER
    _STORE_PROVIDER = provider


def _demo() -> bool:
    """Demo banner only when a temporary ledger is explicitly flagged."""
    return (os.environ.get("FOLLVKIT_USAGE_DEMO") or "").strip() in ("1", "true", "yes")


def _store() -> UsageStore:
    try:
        return UsageStore(_STORE_PROVIDER())
    except OSError as error:  # pragma: no cover - defensive
        raise HTTPException(503, "用量记录暂时无法读取") from error


def _parse_instant(value: str, name: str) -> datetime:
    try:
        parsed = datetime.fromisoformat((value or "").replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(400, f"{name} 不是有效的时间（需要带时区的 ISO 8601）") from None
    if parsed.tzinfo is None:
        raise HTTPException(400, f"{name} 必须包含时区")
    return parsed.astimezone(timezone.utc)


def _range(start: str, end: str) -> tuple[str, str]:
    first = _parse_instant(start, "start")
    last = _parse_instant(end, "end")
    if first >= last:
        raise HTTPException(400, "开始时间必须早于结束时间")
    if last - first > timedelta(days=366):
        raise HTTPException(400, "时间范围最多 366 天")
    return first.isoformat(), last.isoformat()


def _filters(query, provider_id, model, operation, execution_status, usage_status, trigger) -> dict:
    for name, value, allowed in (
            ("operation", operation, OPERATIONS),
            ("execution_status", execution_status, tuple(EXECUTION_STATUS_LABELS)),
            ("usage_status", usage_status, USAGE_STATUSES),
            ("trigger", trigger, TRIGGERS)):
        if value and value not in allowed:
            raise HTTPException(400, f"筛选值无效：{name}")
    safe_query = (query or "").strip()
    if len(safe_query) > 120:
        raise HTTPException(400, "搜索关键词过长")
    return {
        "query": safe_query,
        "provider_id": (provider_id or "").strip()[:160],
        "model": (model or "").strip()[:160],
        "operation": (operation or "").strip(),
        "execution_status": (execution_status or "").strip(),
        "usage_status": (usage_status or "").strip(),
        "trigger": (trigger or "").strip(),
    }


def _load(start: str, end: str, filters: dict) -> dict:
    store = _store()
    try:
        data = store.load_range(start, end)
    except (OSError, sqlite3.Error):
        raise HTTPException(503, "用量记录暂时无法读取，请稍后重试") from None
    annotated = queries.annotate_executions(data["executions"], data["measurements"], data["tasks"])
    # usage_status is a task-level display; filtering it per execution would let
    # a row say "部分已知" while the filter says "完整". Match the task status.
    status_filter = filters.get("usage_status") or ""
    filtered = queries.filter_executions(annotated, {**filters, "usage_status": ""})
    if status_filter:
        grouped: dict[str, list[dict]] = {}
        for item in filtered:
            grouped.setdefault(item["task_id"], []).append(item)
        matching = {
            task_id for task_id, items in grouped.items()
            if queries.usage_status_from_statuses([item["usage"]["status"] for item in items]) == status_filter
        }
        filtered = [item for item in filtered if item["task_id"] in matching]
    selected = {item["execution_id"] for item in filtered}
    measurements = [m for m in data["measurements"] if m.get("execution_id") in selected]
    return {"executions": filtered, "measurements": measurements, "tasks": data["tasks"]}


def _coverage(summary: dict, executions: list[dict]) -> dict:
    total = summary["execution_count"]
    if total == 0:
        return {"state": "empty", "message": "此范围暂无执行记录。",
                "detail": "无执行记录与“有执行但没有用量”是两件事。"}
    counts = summary["usage_status_counts"]
    complete = counts.get("complete", 0)
    snapshots = counts.get("snapshot_only", 0)
    if complete == 0:
        if snapshots == total:
            message = f"已记录 {total} 次执行，仅有会话累计快照。"
        elif counts.get("unsupported", 0) == total:
            message = f"已记录 {total} 次执行，当前接入不支持采集逐任务用量。"
        else:
            message = f"已记录 {total} 次执行，尚未获取到 token 用量。"
    elif complete < total:
        message = (f"已记录 {total} 次执行，{complete} 次用量完整；"
                   f"另有 {total - complete} 次未完整计入。")
    else:
        message = f"已记录 {total} 次执行，用量均已确认。"
    reasons = []
    for code, count in sorted(summary["missing_reason_counts"].items(), key=lambda item: -item[1]):
        label = _MISSING_REASON_LABELS.get(code)
        if label:
            reasons.append(f"{label}（{count} 次）")
    runtimes = {}
    for item in executions:
        runtime = item.get("runtime") or "unknown"
        if runtime not in runtimes:
            capability = usage_capabilities.runtime(runtime)
            runtimes[runtime] = {
                "label": capability.get("label"),
                "measurement": capability.get("measurement"),
                "measurement_status": capability.get("measurement_status"),
                "engine_version": capability.get("engine_version"),
                "reason": capability.get("reason"),
            }
    return {
        "state": "empty" if total == 0 else ("complete" if complete == total else "partial" if complete else "none"),
        "message": message,
        "reasons": reasons,
        "runtimes": runtimes,
        "scope_note": "统计覆盖工作台已记录的执行，不代表工作台之外或未记录的模型调用；未知不等于 0。",
    }


def _status_meta() -> dict:
    return {
        "operations": [{"value": key, "label": value} for key, value in OPERATION_LABELS.items()],
        "triggers": [{"value": key, "label": value} for key, value in TRIGGER_LABELS.items()],
        "usage_statuses": [{"value": key, "label": value} for key, value in USAGE_STATUS_LABELS.items()],
        "execution_statuses": [{"value": key, "label": value} for key, value in EXECUTION_STATUS_LABELS.items()],
    }


@router.get("/summary")
def summary(start: str, end: str,
            query: str = "", provider_id: str = "", model: str = "",
            operation: str = "", execution_status: str = "", usage_status: str = "",
            trigger: str = ""):
    first, last = _range(start, end)
    filters = _filters(query, provider_id, model, operation, execution_status, usage_status, trigger)
    data = _load(first, last, filters)
    result = queries.summarize(data["executions"], data["measurements"], data["tasks"])
    return {
        "range": {"start": first, "end": last},
        "filters": filters,
        "summary": result,
        "coverage": _coverage(result, data["executions"]),
        "meta": _status_meta(),
        "demo": _demo(),
    }


@router.get("/tasks")
def tasks(start: str, end: str, limit: int = Query(50, ge=1, le=100), cursor: str = "",
          query: str = "", provider_id: str = "", model: str = "",
          operation: str = "", execution_status: str = "", usage_status: str = "",
          trigger: str = ""):
    first, last = _range(start, end)
    filters = _filters(query, provider_id, model, operation, execution_status, usage_status, trigger)
    data = _load(first, last, filters)
    result = queries.summarize(data["executions"], data["measurements"], data["tasks"])
    built = queries.build_tasks(data["executions"], data["tasks"])
    # The list only needs the summary row; execution/measurement detail is
    # loaded on demand by the detail endpoint.
    for task in built:
        task.pop("executions", None)
    try:
        page = queries.paginate_tasks(built, limit, cursor)
    except ValueError:
        raise HTTPException(400, "分页游标无效") from None
    return {
        "range": {"start": first, "end": last},
        "filters": filters,
        "limit": limit,
        # The summary always covers the whole filtered range, never one page.
        "summary": result,
        "coverage": _coverage(result, data["executions"]),
        "tasks": page["tasks"],
        "next_cursor": page["next_cursor"],
        "matched_task_count": page["matched_task_count"],
        "meta": _status_meta(),
        "demo": _demo(),
    }


def _task_detail(task_id: str) -> dict:
    store = _store()
    try:
        loaded = store.load_task(task_id)
    except (OSError, sqlite3.Error):
        raise HTTPException(503, "用量记录暂时无法读取，请稍后重试") from None
    if loaded is None:
        raise HTTPException(404, "没有找到这个任务的用量记录；它可能未被记录或已不在本机账本中")
    annotated = queries.annotate_executions(
        loaded["executions"], loaded["measurements"], {task_id: loaded["task"]})
    task = queries.build_task(annotated, loaded["task"])
    executions = []
    for item in annotated:
        capability = usage_capabilities.runtime(item.get("runtime") or "unknown")
        executions.append({
            **item,
            "model": queries.model_identity(item),
            "provider": queries.provider_identity(item),
            "capability": {
                "label": capability.get("label"),
                "measurement": capability.get("measurement"),
                "measurement_status": capability.get("measurement_status"),
                "engine_version": capability.get("engine_version"),
                "reason": capability.get("reason"),
                "limits": capability.get("limits", []),
            },
            "retry_of": item.get("retry_of"),
        })
    original = None
    parent = loaded["task"].get("parent_task_id")
    if parent:
        try:
            available = store.load_task(parent) is not None
        except (OSError, sqlite3.Error):
            available = False
        original = {"task_id": parent, "available": available,
                    "href": f"#/usage/{parent}" if available else None}
    snapshots = [m for item in executions for m in item["usage"].get("snapshots", [])]
    return {
        "task": task,
        "executions": executions,
        "snapshots": snapshots,
        "original_task": original,
        "meta": _status_meta(),
        "coverage": _coverage(
            queries.summarize(annotated, loaded["measurements"], {task_id: loaded["task"]}),
            annotated),
        "demo": _demo(),
    }


@router.get("/tasks/{task_id}")
def task_detail(task_id: str):
    if not task_id or len(task_id) > 200 or "/" in task_id:
        raise HTTPException(404, "没有找到这个任务")
    return _task_detail(task_id)


@router.get("/capabilities")
def capabilities():
    return usage_capabilities.build()
