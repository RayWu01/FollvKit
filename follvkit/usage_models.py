"""Canonical usage records: identity, validation and normalization.

Invariants enforced here (and by :mod:`follvkit.usage_queries`):

* an unknown count is ``None``, never ``0``;
* only non-negative non-bool integers are accepted as counts;
* an engine (runtime) is not a provider, and a configured model is not a
  response-confirmed model;
* a session snapshot is never a task measurement.

Everything is stored as JSON-compatible dicts so the ledger stays forward
compatible; the dataclasses are the validation boundary used by writers.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone

OPERATIONS = ("chat", "breakdown", "skill", "profile", "operation_other", "legacy_unknown")
TRIGGERS = ("user", "continuation", "retry", "scheduled", "unknown")
SOURCE_KINDS = ("chat", "breakdown", "skill", "profile", "other")
SCOPES = ("request", "execution", "session_snapshot")
SOURCES = ("provider_response", "runtime_event", "local_transcript", "legacy")
AGGREGATION_ROLES = ("canonical", "detail_only", "snapshot")
USAGE_STATUSES = ("complete", "partial", "unknown", "unsupported", "snapshot_only")
EXECUTION_STATUSES = ("queued", "running", "completed", "failed", "cancelled", "result_unknown")
MODEL_SOURCES = ("response", "config", "unknown")
PROVIDER_SOURCES = ("response", "config", "unknown")

OPERATION_LABELS = {
    "chat": "对话",
    "breakdown": "爆款拆解",
    "skill": "执行技能",
    "profile": "完善画像",
    "operation_other": "其他操作",
    "legacy_unknown": "旧记录（操作未记录）",
}
TRIGGER_LABELS = {
    "user": "用户发起",
    "continuation": "任务自动继续",
    "retry": "失败重试",
    "scheduled": "定时执行",
    "unknown": "来源未记录",
}
USAGE_STATUS_LABELS = {
    "complete": "完整",
    "partial": "部分已知",
    "unknown": "未获取",
    "unsupported": "不支持采集",
    "snapshot_only": "仅会话累计",
}
EXECUTION_STATUS_LABELS = {
    "queued": "排队中",
    "running": "执行中",
    "completed": "已完成",
    "failed": "已失败",
    "cancelled": "已取消",
    "result_unknown": "结果待确认",
}

MAX_TITLE = 80
MAX_ID = 200
MAX_REF = 400
_SAFE_ID = re.compile(r"^[A-Za-z0-9:_.\-]{1,200}$")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def count(value) -> int | None:
    """Strict count: bools, negatives, floats and numeric strings are not counts."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value >= 0:
        return value
    return None


def clean_text(value, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = "".join(ch for ch in value if ch >= " " or ch in "\t").strip()
    if not text:
        return None
    return text[:limit]


def clean_id(value, limit: int = MAX_ID) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > limit:
        return None
    return text


def clean_ref(value) -> str | None:
    """Internal business reference. Never a client-supplied clickable URL."""
    text = clean_text(value, MAX_REF)
    if text is None:
        return None
    if text.lower().startswith(("http://", "https://", "javascript:", "data:")):
        return None
    return text


def iso_or_none(value) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc).isoformat()


def epoch_ms(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


def usage_status_of(input_tokens, output_tokens) -> str:
    if input_tokens is None and output_tokens is None:
        return "unknown"
    if input_tokens is not None and output_tokens is not None:
        return "complete"
    return "partial"


@dataclass(frozen=True)
class UsageTaskContext:
    """Business identity of one user-recognisable operation."""

    task_id: str
    operation: str
    object_ref: str | None = None
    object_title: str | None = None
    source_kind: str = "other"
    source_id: str | None = None
    account_id: str | None = None
    persona_id: str | None = None
    trigger: str = "unknown"
    parent_task_id: str | None = None
    retry_of: str | None = None
    operation_label: str | None = None

    def validated(self) -> "UsageTaskContext":
        task_id = clean_id(self.task_id) or f"task-{hashlib.sha256((self.operation or '').encode()).hexdigest()[:12]}"
        operation = self.operation if self.operation in OPERATIONS else "operation_other"
        trigger = self.trigger if self.trigger in TRIGGERS else "unknown"
        source_kind = self.source_kind if self.source_kind in SOURCE_KINDS else "other"
        # A persona is not an account: never promote one into account_id.
        account = clean_id(self.account_id)
        persona = clean_id(self.persona_id)
        return UsageTaskContext(
            task_id=task_id,
            operation=operation,
            object_ref=clean_ref(self.object_ref),
            object_title=clean_text(self.object_title, MAX_TITLE),
            source_kind=source_kind,
            source_id=clean_id(self.source_id),
            account_id=account,
            persona_id=persona,
            trigger=trigger,
            parent_task_id=clean_id(self.parent_task_id),
            retry_of=clean_id(self.retry_of),
            operation_label=clean_text(self.operation_label, 40),
        )

    def to_dict(self) -> dict:
        value = self.validated()
        data = asdict(value)
        data["label"] = (value.operation_label or OPERATION_LABELS.get(value.operation, "操作"))
        return data


@dataclass
class UsageExecution:
    execution_id: str
    task_id: str
    runtime: str
    started_at: str
    finished_at: str | None = None
    duration_ms: int | None = None
    execution_status: str = "running"
    last_seen_at: str | None = None
    status_source: str = "runtime"
    requested_model: str | None = None
    resolved_model: str | None = None
    model_source: str = "unknown"
    provider_id: str | None = None
    provider_label: str | None = None
    provider_source: str = "unknown"
    native_session_id: str | None = None
    legacy_record_id: str | None = None
    retry_of: str | None = None
    context_refs: list = field(default_factory=list)

    def validated(self) -> dict:
        status = self.execution_status if self.execution_status in EXECUTION_STATUSES else "result_unknown"
        model_source = self.model_source if self.model_source in MODEL_SOURCES else "unknown"
        provider_source = self.provider_source if self.provider_source in PROVIDER_SOURCES else "unknown"
        duration = count(self.duration_ms)
        return {
            "execution_id": clean_id(self.execution_id) or "",
            "task_id": clean_id(self.task_id) or "",
            "runtime": clean_text(self.runtime, 40) or "unknown",
            "started_at": iso_or_none(self.started_at) or now_iso(),
            "finished_at": iso_or_none(self.finished_at),
            "duration_ms": duration,
            "execution_status": status,
            "last_seen_at": iso_or_none(self.last_seen_at) or now_iso(),
            "status_source": clean_text(self.status_source, 20) or "runtime",
            "requested_model": clean_text(self.requested_model, 160),
            "resolved_model": clean_text(self.resolved_model, 160),
            "model_source": model_source,
            "provider_id": clean_id(self.provider_id, 160),
            "provider_label": clean_text(self.provider_label, 160),
            "provider_source": provider_source,
            "native_session_id": clean_id(self.native_session_id, 200),
            "legacy_record_id": clean_id(self.legacy_record_id, 200),
            "retry_of": clean_id(self.retry_of, 200),
            "context_refs": _clean_context_refs(self.context_refs),
        }

    def to_dict(self) -> dict:
        return self.validated()


@dataclass
class UsageMeasurement:
    measurement_id: str
    execution_id: str
    scope: str = "request"
    source: str = "runtime_event"
    source_version: str | None = None
    observed_at: str | None = None
    upstream_request_id: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_input_tokens: int | None = None
    reasoning_tokens: int | None = None
    aggregation_role: str = "canonical"
    usage_status: str = "unknown"
    missing_reason: str | None = None
    context_refs: list = field(default_factory=list)
    provider_metrics: dict | None = None
    label: str | None = None
    detail: dict | None = None

    def validated(self) -> dict:
        scope = self.scope if self.scope in SCOPES else "request"
        source = self.source if self.source in SOURCES else "legacy"
        role = self.aggregation_role if self.aggregation_role in AGGREGATION_ROLES else (
            "snapshot" if scope == "session_snapshot" else "canonical")
        input_tokens = count(self.input_tokens)
        output_tokens = count(self.output_tokens)
        cached = count(self.cached_input_tokens)
        reasoning = count(self.reasoning_tokens)
        if reasoning is not None and output_tokens is not None and reasoning > output_tokens:
            reasoning = None
        status = self.usage_status if self.usage_status in USAGE_STATUSES else usage_status_of(input_tokens, output_tokens)
        if scope == "session_snapshot":
            role = "snapshot"
            status = "snapshot_only"
        return {
            "measurement_id": clean_id(self.measurement_id) or "",
            "execution_id": clean_id(self.execution_id) or "",
            "scope": scope,
            "source": source,
            "source_version": clean_text(self.source_version, 40),
            "observed_at": iso_or_none(self.observed_at),
            "upstream_request_id": clean_id(self.upstream_request_id, 200),
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cached_input_tokens": cached,
            "reasoning_tokens": reasoning,
            "aggregation_role": role,
            "usage_status": status,
            "missing_reason": clean_text(self.missing_reason, 80),
            "context_refs": [ref for ref in (self.context_refs or []) if isinstance(ref, dict)][:20],
            "provider_metrics": self.provider_metrics if isinstance(self.provider_metrics, dict) else None,
            "label": clean_text(self.label, 80),
            "detail": self.detail if isinstance(self.detail, dict) else None,
        }

    def to_dict(self) -> dict:
        return self.validated()


def _clean_context_refs(refs) -> list[dict]:
    """Whitelisted context metadata: source, detail, status, reference."""
    cleaned = []
    for ref in refs or []:
        if not isinstance(ref, dict):
            continue
        source = clean_text(ref.get("source"), 40)
        if source is None:
            continue
        cleaned.append({
            "source": source,
            "detail": clean_text(ref.get("detail"), 300),
            "status": ref.get("status") if ref.get("status") in ("business_provided", "confirmed_sent", "not_captured") else "business_provided",
            "reference": clean_ref(ref.get("reference")),
        })
    return cleaned[:20]


def normalize_provider_usage(raw: dict) -> dict:
    """OpenAI-compatible usage where ``prompt_tokens`` includes cached tokens.

    Cached input is a *subset* of the input, so it is recorded separately and
    never added again.  ``reasoning_tokens`` is a subset of the output.
    """
    if not isinstance(raw, dict):
        return {"input_tokens": None, "output_tokens": None, "cached_input_tokens": None,
                "reasoning_tokens": None, "provider_metrics": None,
                "usage_status": "unknown", "missing_reason": "usage_missing"}
    details = raw.get("prompt_tokens_details") or raw.get("input_tokens_details") or {}
    if not isinstance(details, dict):
        details = {}
    completion_details = raw.get("completion_tokens_details") or {}
    if not isinstance(completion_details, dict):
        completion_details = {}
    input_tokens = count(raw.get("prompt_tokens"))
    if input_tokens is None:
        input_tokens = count(raw.get("input_tokens"))
    if input_tokens is None:
        input_tokens = count(raw.get("inputTokens"))
    output_tokens = count(raw.get("completion_tokens"))
    if output_tokens is None:
        output_tokens = count(raw.get("output_tokens"))
    if output_tokens is None:
        output_tokens = count(raw.get("outputTokens"))
    cached = count(details.get("cached_tokens"))
    if cached is None:
        cached = count(raw.get("cache_read_input_tokens"))
    if cached is None:
        cached = count(raw.get("cachedInputTokens"))
    reasoning = count(completion_details.get("reasoning_tokens"))
    if reasoning is None:
        reasoning = count(raw.get("reasoning_tokens"))
    if reasoning is None:
        reasoning = count(raw.get("reasoningTokens"))
    if reasoning is not None and output_tokens is not None and reasoning > output_tokens:
        reasoning = None
    if cached is not None and input_tokens is not None and cached > input_tokens:
        # A cached bucket larger than the prompt contradicts the provider's own
        # semantics; keep the prompt known and drop the unprovable detail.
        cached = None
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cached_input_tokens": cached,
        "reasoning_tokens": reasoning,
        "provider_metrics": None,
        "usage_status": usage_status_of(input_tokens, output_tokens),
        "missing_reason": None if input_tokens is not None or output_tokens is not None else "usage_missing",
    }


def normalize_measurement(event, *, source: str = "runtime_event",
                          measurement_id: str | None = None,
                          execution_id: str = "", scope: str | None = None,
                          aggregation_role: str | None = None,
                          source_version: str | None = None,
                          observed_at: str | None = None,
                          missing_reason: str | None = None,
                          label: str | None = None,
                          provider_metrics: dict | None = None,
                          detail: dict | None = None) -> dict:
    """Normalize one observed event into a validated measurement dict.

    ``session_snapshot`` and execution scopes are explicit; anything else is a
    single request.  Passing a capability whose ``measurement`` is
    ``session_snapshot`` never upgrades a snapshot into a task measurement.
    """
    if scope is None:
        scope = "request"
    values = normalize_provider_usage(event if isinstance(event, dict) else {})
    if provider_metrics is not None:
        merged = dict(values.get("provider_metrics") or {})
        merged.update(provider_metrics)
        values["provider_metrics"] = merged
    measurement = UsageMeasurement(
        measurement_id=measurement_id or "",
        execution_id=execution_id,
        scope=scope,
        source=source,
        source_version=source_version,
        observed_at=observed_at,
        upstream_request_id=(event or {}).get("id") if isinstance(event, dict) else None,
        input_tokens=values["input_tokens"],
        output_tokens=values["output_tokens"],
        cached_input_tokens=values["cached_input_tokens"],
        reasoning_tokens=values["reasoning_tokens"],
        aggregation_role=aggregation_role or (
            "snapshot" if scope == "session_snapshot" else "canonical"),
        usage_status=(missing_reason and "unknown") if missing_reason else values["usage_status"],
        missing_reason=missing_reason or values["missing_reason"],
        provider_metrics=values["provider_metrics"],
        label=label,
        detail=detail,
    )
    return measurement.validated()
