"""One accounting口径 for lists, summaries and the task detail view.

The UI must never add a summary to its sub-requests, never count a session
snapshot as task usage, and never turn an unknown value into zero.  All three
rules live here so the API and the page cannot drift apart.
"""
from __future__ import annotations

import base64
import binascii
import json

from .usage_models import (
    OPERATION_LABELS, TRIGGER_LABELS, USAGE_STATUS_LABELS, EXECUTION_STATUS_LABELS,
    usage_status_of,
)

METRICS = ("input_tokens", "output_tokens", "cached_input_tokens", "reasoning_tokens")

_EXECUTION_ORDER = {
    "completed": 0, "running": 1, "queued": 2, "result_unknown": 3,
    "cancelled": 4, "failed": 5,
}


def _metric_completeness(known: int, total: int) -> str:
    if total <= 0 or known <= 0:
        return "none"
    return "complete" if known >= total else "partial"


def group_measurements(measurements: list[dict]) -> dict[str, list[dict]]:
    grouped: dict[str, list[dict]] = {}
    for measurement in measurements or []:
        execution_id = measurement.get("execution_id")
        if not execution_id:
            continue
        grouped.setdefault(execution_id, []).append(measurement)
    return grouped


def execution_accounting(execution: dict, measurements: list[dict]) -> dict:
    """Fold one execution's measurements into exact, non-double-counted values.

    * an execution-scope canonical aggregate wins over its own request rows;
    * otherwise every canonical request must be known before a sum is a total;
    * a session snapshot never contributes to the task totals.
    """
    canonical = [m for m in measurements if m.get("aggregation_role") == "canonical"]
    execution_scope = [m for m in canonical if m.get("scope") == "execution"]
    request_scope = [m for m in canonical if m.get("scope") == "request"]
    snapshots = [m for m in measurements if m.get("scope") == "session_snapshot"
                 or m.get("aggregation_role") == "snapshot"]

    if execution_scope:
        basis = "execution"
        source = execution_scope
    elif request_scope:
        basis = "requests"
        source = request_scope
    else:
        basis = "none"
        source = []

    values: dict[str, int | None] = {metric: None for metric in METRICS}
    fully_known: dict[str, bool] = {metric: False for metric in METRICS}
    if basis == "execution":
        if len(source) == 1:
            for metric in METRICS:
                value = source[0].get(metric)
                known_value = value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None
                values[metric] = known_value
                fully_known[metric] = known_value is not None
        # Two contradictory aggregate rows are ambiguous: stay unknown rather
        # than pick one or add them.
    elif basis == "requests":
        for metric in METRICS:
            samples = [m.get(metric) for m in source]
            known = [s for s in samples if isinstance(s, int) and not isinstance(s, bool) and s >= 0]
            # Confirmed part is always shown; the execution stays "not fully
            # counted" while any request for this metric is unknown.
            values[metric] = sum(known) if known else None
            fully_known[metric] = bool(samples) and len(known) == len(samples)

    known_requests = sum(1 for m in source if m.get("usage_status") in ("complete", "partial"))
    missing_requests = len(source) - known_requests
    has_known = any(values[metric] is not None for metric in METRICS)
    if basis == "requests":
        # "Complete" requires every request to report both core metrics; a
        # confirmed subset is "partial" even when input and output both exist.
        status = ("complete" if fully_known["input_tokens"] and fully_known["output_tokens"]
                  else "partial" if has_known else "unknown")
    elif basis == "execution":
        status = usage_status_of(values["input_tokens"], values["output_tokens"])
    else:
        status = "snapshot_only" if snapshots else "unknown"
    missing_reason = next((m.get("missing_reason") for m in measurements if m.get("missing_reason")), None)
    if status == "unknown" and missing_reason is None:
        missing_reason = "usage_not_reported"

    return {
        "status": status,
        "values": values,
        "fully_known": fully_known,
        "basis": basis,
        "request_count": len(request_scope),
        "known_request_count": known_requests,
        "missing_request_count": missing_requests,
        "snapshot_count": len(snapshots),
        "missing_reason": missing_reason,
        "measurements": sorted(measurements, key=lambda m: (
            m.get("scope") != "request", m.get("observed_at") or "", m.get("measurement_id") or "")),
        "snapshots": snapshots,
        "details": [m for m in measurements if m.get("aggregation_role") == "detail_only"],
    }


def _route_from_measurements(execution: dict, measurements: list[dict]) -> dict:
    """Backfilled legacy rows carry the response-confirmed route on each request.

    The route is evidence recorded at capture time, not a guess from the task
    title, so it can upgrade "model unknown" to "response confirmed".  A row
    that already has a response-confirmed model is never overwritten.
    """
    if execution.get("model_source") == "response" and execution.get("resolved_model"):
        return execution
    for measurement in reversed(measurements):
        if measurement.get("source") != "local_transcript":
            continue
        detail = measurement.get("detail")
        route = detail.get("route") if isinstance(detail, dict) else None
        if not isinstance(route, dict):
            continue
        model = route.get("model")
        provider = route.get("provider")
        if not isinstance(model, str) or not model:
            continue
        enriched = dict(execution)
        enriched["resolved_model"] = model
        enriched["model_source"] = "response"
        if isinstance(provider, str) and provider:
            enriched["provider_id"] = provider
            enriched["provider_label"] = provider
            enriched["provider_source"] = "response"
        return enriched
    return execution


def annotate_executions(executions: list[dict], measurements: list[dict],
                        task_contexts: dict[str, dict] | None = None) -> list[dict]:
    grouped = group_measurements(measurements)
    contexts = task_contexts or {}
    annotated = []
    for execution in executions:
        grouped_measurements = grouped.get(execution.get("execution_id"), [])
        accounting = execution_accounting(execution, grouped_measurements)
        task = contexts.get(execution.get("task_id"), {})
        item = _route_from_measurements(dict(execution), accounting["measurements"])
        if (execution.get("legacy_record_id") and not accounting["measurements"]
                and accounting.get("missing_reason") == "usage_not_reported"):
            # Say what actually happened: the old ledger row was written before
            # per-request capture existed, and can be backfilled from the native
            # session when a binding exists.
            accounting = {**accounting, "missing_reason": "legacy_not_captured"}
        item["usage"] = accounting
        item["operation"] = task.get("operation", "legacy_unknown")
        item["operation_label"] = task.get("label") or OPERATION_LABELS.get(item["operation"], "操作")
        item["task_title"] = task.get("object_title")
        item["task_ref"] = task.get("object_ref")
        item["task_trigger"] = task.get("trigger", execution.get("trigger") or "unknown")
        annotated.append(item)
    return annotated


def summarize(executions: list[dict], measurements: list[dict],
              task_contexts: dict[str, dict] | None = None) -> dict:
    """Range summary: independent of list pagination, never unknown→0."""
    annotated = annotate_executions(executions, measurements, task_contexts)
    total = len(annotated)
    metrics = {}
    for metric in METRICS:
        known = [item["usage"]["values"][metric] for item in annotated
                 if item["usage"]["values"][metric] is not None]
        complete = [item for item in annotated if item["usage"].get("fully_known", {}).get(metric)]
        metrics[metric] = {
            # Sum of confirmed parts: a partially known execution contributes
            # only what was confirmed, and is still counted as not fully included.
            "known_value": sum(known) if known else None,
            "known_execution_count": len(complete),
            "missing_execution_count": total - len(complete),
            # Confirmed parts make a metric "partial", not "none": the page must
            # say "已确认 X tokens" and still list how many executions are missing.
            "completeness": ("complete" if total and len(complete) == total
                             else "partial" if known else "none"),
        }
    status_counts: dict[str, int] = {}
    reason_counts: dict[str, int] = {}
    for item in annotated:
        status = item["usage"]["status"]
        status_counts[status] = status_counts.get(status, 0) + 1
        reason = item["usage"].get("missing_reason")
        if reason and status in ("unknown", "partial"):
            reason_counts[reason] = reason_counts.get(reason, 0) + 1
    completeness = "none"
    if total and status_counts.get("complete", 0) == total:
        completeness = "complete"
    elif status_counts.get("complete", 0) or status_counts.get("partial", 0):
        completeness = "partial"
    task_ids = {item.get("task_id") for item in annotated if item.get("task_id")}
    return {
        "execution_count": total,
        "task_count": len(task_ids),
        "metrics": metrics,
        "completeness": completeness,
        "usage_status_counts": status_counts,
        "missing_reason_counts": reason_counts,
        "empty": total == 0,
    }


def model_identity(execution: dict) -> dict:
    """Resolved model is response-confirmed; a configured model is only that."""
    resolved = execution.get("resolved_model")
    requested = execution.get("requested_model")
    if resolved and execution.get("model_source") == "response":
        return {"label": resolved, "model": resolved, "source": "response",
                "confirmed": True, "quality": "response"}
    if requested:
        return {"label": requested, "model": requested, "source": "config",
                "confirmed": False, "quality": "config"}
    if resolved:
        return {"label": resolved, "model": resolved, "source": "config",
                "confirmed": False, "quality": "config"}
    return {"label": None, "model": None, "source": "unknown",
            "confirmed": False, "quality": "unknown"}


def provider_identity(execution: dict) -> dict:
    if execution.get("provider_source") == "response" and execution.get("provider_id"):
        return {"id": execution["provider_id"],
                "label": execution.get("provider_label") or execution["provider_id"],
                "source": "response"}
    return {"id": None, "label": None, "source": "unknown"}


def usage_status_from_statuses(statuses: list[str]) -> str:
    """Task-level usage status: complete only when every execution is complete."""
    if statuses and all(status == "complete" for status in statuses):
        return "complete"
    if any(status in ("complete", "partial") for status in statuses):
        return "partial"
    if statuses and all(status == "snapshot_only" for status in statuses):
        return "snapshot_only"
    if any(status == "unsupported" for status in statuses):
        return "unsupported"
    return "unknown"


def build_task(executions: list[dict], task: dict) -> dict:
    """Aggregate one task from its (already annotated) executions."""
    latest = max((item.get("started_at") or "" for item in executions), default="")
    first = min((item.get("started_at") or "" for item in executions), default="")
    statuses = [item["usage"]["status"] for item in executions]
    usage_status = usage_status_from_statuses(statuses)

    values = {}
    for metric in METRICS:
        known = [item["usage"]["values"][metric] for item in executions
                 if item["usage"]["values"][metric] is not None]
        values[metric] = sum(known) if known else None
    missing = sum(1 for item in executions if item["usage"]["status"] in ("unknown", "unsupported"))
    complete_executions = sum(1 for item in executions if item["usage"]["status"] == "complete")

    models: dict[tuple, dict] = {}
    for item in executions:
        model = model_identity(item)
        provider = provider_identity(item)
        key = (provider.get("id"), model.get("model"), model.get("source"))
        if key not in models:
            models[key] = {
                "model": model.get("model"),
                "source": model.get("source"),
                "model_source": model.get("source"),
                "label": model.get("label"),
                "provider_id": provider.get("id"),
                "provider_label": provider.get("label"),
                "provider_source": provider.get("source"),
                "engine": item.get("runtime"),
                "execution_count": 0,
                "input_tokens": None,
                "output_tokens": None,
            }
        bucket = models[key]
        bucket["execution_count"] += 1
        for metric in ("input_tokens", "output_tokens"):
            known_value = item["usage"]["values"].get(metric)
            if known_value is not None:
                bucket[metric] = (bucket[metric] or 0) + known_value

    execution_status = min(
        (item.get("execution_status", "result_unknown") for item in executions),
        key=lambda value: _EXECUTION_ORDER.get(value, 9), default="result_unknown")

    return {
        "task_id": task.get("task_id"),
        "operation": task.get("operation"),
        "operation_label": task.get("label") or OPERATION_LABELS.get(task.get("operation"), "操作"),
        "object_title": task.get("object_title"),
        "object_ref": task.get("object_ref"),
        "trigger": task.get("trigger", "unknown"),
        "trigger_label": TRIGGER_LABELS.get(task.get("trigger", "unknown"), "来源未记录"),
        "source_kind": task.get("source_kind"),
        "source_id": task.get("source_id"),
        "persona_id": task.get("persona_id"),
        "runtime": executions[0].get("runtime") if executions else None,
        "execution_count": len(executions),
        "retry_count": max(0, len(executions) - 1),
        "first_started_at": first,
        "latest_started_at": latest,
        "execution_status": execution_status,
        "execution_status_label": EXECUTION_STATUS_LABELS.get(execution_status, "结果待确认"),
        "usage_status": usage_status,
        "usage_status_label": USAGE_STATUS_LABELS.get(usage_status, "未获取"),
        "values": values,
        "missing_execution_count": missing,
        "complete_execution_count": complete_executions,
        "failed_count": sum(1 for item in executions
                            if item.get("execution_status") == "failed"),
        "cancelled_count": sum(1 for item in executions
                               if item.get("execution_status") == "cancelled"),
        # The row shows the first entry: prefer a response-confirmed model so a
        # single unreadable retry does not hide the model the task actually used.
        "models": sorted(models.values(), key=lambda item: (
            item.get("source") != "response",
            -(item.get("execution_count") or 0),
            item.get("model") or "",
        )),
        "executions": sorted(executions, key=lambda item: (item.get("started_at") or "", item.get("execution_id") or "")),
    }


def build_tasks(executions: list[dict], task_contexts: dict[str, dict]) -> list[dict]:
    grouped: dict[str, list[dict]] = {}
    for item in executions:
        grouped.setdefault(item.get("task_id") or "", []).append(item)
    tasks = []
    for task_id, items in grouped.items():
        task = task_contexts.get(task_id) or {"task_id": task_id, "operation": items[0].get("operation", "legacy_unknown")}
        tasks.append(build_task(items, task))
    tasks.sort(key=lambda task: (task["latest_started_at"] or "", task["task_id"] or ""), reverse=True)
    return tasks


def _contains(value, needle: str) -> bool:
    return isinstance(value, str) and needle in value.lower()


def filter_executions(executions: list[dict], filters: dict) -> list[dict]:
    query = (filters.get("query") or "").strip().lower()
    provider = (filters.get("provider_id") or "").strip()
    model = (filters.get("model") or "").strip()
    operation = (filters.get("operation") or "").strip()
    execution_status = (filters.get("execution_status") or "").strip()
    usage_status = (filters.get("usage_status") or "").strip()
    trigger = (filters.get("trigger") or "").strip()
    selected = []
    for item in executions:
        if provider:
            candidates = {item.get("provider_id"), item.get("provider_label")}
            if provider not in candidates:
                continue
        if model and model not in {item.get("resolved_model"), item.get("requested_model")}:
            continue
        if operation and item.get("operation") != operation:
            continue
        if execution_status and item.get("execution_status") != execution_status:
            continue
        if usage_status and item["usage"]["status"] != usage_status:
            continue
        if trigger and item.get("task_trigger") != trigger:
            continue
        if query:
            haystack = (item.get("task_title") or "", item.get("operation_label") or "",
                        item.get("task_id") or "")
            if not any(query in (value or "").lower() for value in haystack):
                continue
        selected.append(item)
    return selected


def encode_cursor(task: dict) -> str:
    raw = json.dumps([task.get("latest_started_at") or "", task.get("task_id") or ""],
                     ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(value: str) -> tuple[str, str] | None:
    if not value:
        return None
    try:
        padding = "=" * (-len(value) % 4)
        raw = base64.urlsafe_b64decode(value + padding).decode("utf-8")
        parsed = json.loads(raw)
    except (ValueError, binascii.Error, UnicodeDecodeError):
        return None
    if not isinstance(parsed, list) or len(parsed) != 2 or not all(isinstance(v, str) for v in parsed):
        return None
    return parsed[0], parsed[1]


def paginate_tasks(tasks: list[dict], limit: int, cursor: str | None) -> dict:
    """Cursor on (latest_started_at, task_id) so same-second rows never skip."""
    decoded = decode_cursor(cursor or "")
    if cursor and decoded is None:
        raise ValueError("invalid_cursor")
    items = tasks
    if decoded is not None:
        last_time, last_id = decoded
        items = [task for task in tasks
                 if (task["latest_started_at"] or "", task["task_id"] or "") < (last_time, last_id)]
    page = items[:limit]
    has_more = len(items) > limit
    next_cursor = encode_cursor(page[-1]) if has_more and page else None
    return {"tasks": page, "next_cursor": next_cursor, "matched_task_count": len(tasks),
            "has_more": has_more}


def visibility(task: dict) -> dict:
    """Small display DTO used by the page; keeps unknown distinct from zero."""
    return {
        "usage_status": task.get("usage_status"),
        "usage_status_label": USAGE_STATUS_LABELS.get(task.get("usage_status"), "未获取"),
        "execution_count": task.get("execution_count"),
        "missing_execution_count": task.get("missing_execution_count"),
    }
