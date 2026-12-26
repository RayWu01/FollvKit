"""Best-effort usage tracking: a statistics failure must never break a run.

The tracker writes both the legacy ``records`` row (so ``/api/usage`` keeps
working) and the V2 execution/measurement tables.  Every method swallows its
own failures with a structured log: generation, retries and lock release must
behave exactly as they did before usage accounting existed.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import datetime, timezone

from . import dsh_transcript, usage_capabilities
from .usage_models import (
    OPERATION_LABELS, TRIGGER_LABELS, UsageExecution, UsageMeasurement,
    UsageTaskContext, count, epoch_ms, normalize_provider_usage, usage_status_of,
)
from .usage_queries import execution_accounting
from .usage_store import UsageStore

LOGGER = logging.getLogger(__name__)

_PLACEHOLDER_MODELS = frozenset({"引擎默认模型（未返回名称）", "引擎默认模型", "未知", "unknown", ""})
_STATUS_MAP = {
    "completed": "completed",
    "failed": "failed",
    "cancelled": "cancelled",
    "timeout": "failed",
    "stopped": "cancelled",
    "shutdown": "cancelled",
    "running": "running",
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class UsageTracker:
    def __init__(self, path, *, task_id=None, session=None, runtime="unknown", model=None,
                 persona=None, attachments=0, interactive=True, context=None,
                 native_id="", background=False, env=None):
        self.path = path
        self.store = UsageStore(path)
        self.session = session if isinstance(session, str) else ""
        self.runtime = runtime if isinstance(runtime, str) and runtime else "unknown"
        self.persona = persona if isinstance(persona, str) else None
        self.attachments = count(attachments) or 0
        self.interactive = bool(interactive)
        self.background = bool(background)
        self.env = env
        self.native_id = native_id or ""
        self.requested_model = self._clean_model(model)
        self.execution_id = uuid.uuid4().hex
        self.task_id = ""
        self.context = {}
        self.context_refs: list[dict] = []
        self.retry_of: str | None = None
        self.measurements: dict[str, dict] = {}
        self.started_at: str | None = None
        self.finished_at: str | None = None
        self.begin_monotonic: float | None = None
        self.active = False
        self.status = "running"
        self.status_source = "task_ledger"
        self.resolved_model: str | None = None
        self.model_source = "config" if self.requested_model else "unknown"
        self.provider_id: str | None = None
        self.provider_label: str | None = None
        self.provider_source = "unknown"
        self.compatibility: list[str] = []
        self.enrichment = {"attempted": False, "status": None, "reason": None, "found": False}
        try:
            self.capability = usage_capabilities.runtime(self.runtime, self.env)
        except Exception:  # pragma: no cover - capability probing is best effort
            self.capability = {"measurement_status": "unsupported", "measurement": "unknown"}
        self._build_context(context, task_id)
        self.data = self._legacy_record()

    # -- context -------------------------------------------------------------
    def _clean_model(self, model):
        if not isinstance(model, str):
            return None
        value = model.strip()
        return None if value in _PLACEHOLDER_MODELS else value or None

    def _build_context(self, context, task_id):
        if isinstance(context, UsageTaskContext):
            ctx = context
        elif isinstance(context, dict):
            ctx = UsageTaskContext(
                task_id=context.get("task_id") or task_id or self.session or self.execution_id,
                operation=context.get("operation") or "chat",
                object_ref=context.get("object_ref"),
                object_title=context.get("object_title"),
                source_kind=context.get("source_kind") or "other",
                source_id=context.get("source_id"),
                account_id=context.get("account_id"),
                persona_id=context.get("persona_id") or self.persona,
                trigger=context.get("trigger") or ("user" if self.interactive else "unknown"),
                parent_task_id=context.get("parent_task_id"),
                retry_of=context.get("retry_of"),
                operation_label=context.get("label") or context.get("operation_label"),
            )
        else:
            ctx = UsageTaskContext(
                task_id=task_id or self.session or self.execution_id,
                operation="chat",
                object_ref=None,
                object_title=None,
                source_kind="chat",
                source_id=self.session or None,
                persona_id=self.persona,
                trigger="user" if self.interactive else "unknown",
            )
        ctx = ctx.validated()
        self.task_id = ctx.task_id
        self.context = ctx.to_dict()
        if self.context.get("persona_id"):
            self.context_refs.append({
                "source": "账号画像", "detail": self.context["persona_id"],
                "status": "business_provided", "reference": f"profile:{self.context['persona_id']}"})
        if self.attachments:
            self.context_refs.append({
                "source": "附件", "detail": f"{self.attachments} 个",
                "status": "business_provided", "reference": None})
        if self.runtime == "api":
            self.context_refs.append({
                "source": "上下文范围", "detail": "工作台提供的系统指令、历史消息与用户输入",
                "status": "business_provided", "reference": None})
        else:
            self.context_refs.append({
                "source": "上下文范围",
                "detail": "由执行引擎管理，内部工具与完整上下文不可见",
                "status": "not_captured", "reference": None})

    def _legacy_record(self) -> dict:
        label = OPERATION_LABELS.get(self.context.get("operation"), "操作")
        if self.context.get("operation_label"):
            label = self.context["operation_label"]
        return {
            "id": self.execution_id,
            "task_id": self.task_id,
            "session": self.session,
            "started_at": None,
            "runtime": self.runtime,
            "provider": None,
            "provider_id": None,
            "model": self.requested_model or "引擎默认模型（未返回名称）",
            "persona": self.persona,
            "title": label,
            "stage": label,
            "trigger": TRIGGER_LABELS.get(self.context.get("trigger", "unknown"), "来源未记录"),
            "scope": "request" if self.runtime == "api" else "turn",
            "status": "running",
            "precision": "unknown",
            "contexts": list(self.context_refs),
            "operation": self.context.get("operation"),
            "object_title": self.context.get("object_title"),
            "v2_execution_id": self.execution_id,
        }

    # -- lifecycle -----------------------------------------------------------
    def begin(self):
        try:
            if self.active:
                return
            try:
                # A second execution for one task is a retry of the previous
                # attempt; the task itself and its trigger stay unchanged.
                self.retry_of = self.store.latest_execution_id(self.task_id)
            except Exception:
                self.retry_of = None
            self.started_at = _now()
            self.begin_monotonic = time.monotonic()
            self.active = True
            self.data["started_at"] = self.started_at
            self.data["status"] = "running"
            self._persist()
        except Exception:
            LOGGER.warning("Usage ledger: begin failed", exc_info=False)

    def bind_native(self, identifier):
        """Record the native session id as soon as the adapter binds it."""
        try:
            if isinstance(identifier, str) and identifier:
                self.native_id = identifier
                if self.active:
                    self._persist()
        except Exception:
            LOGGER.warning("Usage ledger: native session bind failed", exc_info=False)

    def observe(self, kind, data):
        try:
            if kind == "request":
                self._observe_request(data)
            elif kind == "usage":
                self._observe_usage(data)
            elif kind == "usage_snapshot":
                self._observe_snapshot(data)
            elif kind == "compatibility":
                self._observe_compatibility(data)
            elif kind == "context":
                self._observe_context(data)
        except Exception:
            LOGGER.warning("Usage ledger: observe failed", exc_info=False)

    def _observe_request(self, data):
        if not self.active:
            self.begin()
        if not isinstance(data, dict):
            return
        model = self._clean_model(data.get("model"))
        if model and not self.requested_model:
            self.requested_model = model
            self.data["model"] = model
            if self.model_source == "unknown":
                self.model_source = "config"
        provider = data.get("provider")
        provider_id = data.get("provider_id")
        if isinstance(provider, str) and provider:
            self.provider_label = provider[:160]
            self.provider_id = provider_id[:160] if isinstance(provider_id, str) and provider_id else None
            self.provider_source = "config"
        history = count(data.get("history_messages"))
        if history is not None:
            self.context_refs.append({
                "source": "历史对话", "detail": f"{history} 条消息",
                "status": "business_provided", "reference": None})
        if not self.active:
            self.begin()

    def _observe_usage(self, data):
        if not self.active:
            self.begin()
        if not isinstance(data, dict):
            return
        total = data.get("total")
        if isinstance(total, dict):
            values = normalize_provider_usage(total)
            # Legacy /api/usage consumers still read `session_total`; it stays a
            # snapshot and never feeds the task totals.
            self.data["session_total"] = {
                "input_tokens": values["input_tokens"],
                "output_tokens": values["output_tokens"],
                "cached_tokens": values["cached_input_tokens"],
            }
            self._store_measurement(UsageMeasurement(
                measurement_id=f"s:{self.execution_id}:snapshot:codex",
                execution_id=self.execution_id,
                scope="session_snapshot",
                source="runtime_event",
                source_version="codex-usage",
                observed_at=_now(),
                input_tokens=values["input_tokens"],
                output_tokens=values["output_tokens"],
                cached_input_tokens=values["cached_input_tokens"],
                aggregation_role="snapshot",
                usage_status="snapshot_only",
                missing_reason="session_cumulative_only",
                label="会话累计快照",
                provider_metrics={"thread_id": (data.get("thread_id") or "")[:160] or None},
            ).to_dict())
            return
        values = normalize_provider_usage(data)
        self._store_measurement(UsageMeasurement(
            measurement_id=f"r:{self.execution_id}:0",
            execution_id=self.execution_id,
            scope="request",
            source="provider_response",
            source_version="openai-chat-completions",
            observed_at=_now(),
            input_tokens=values["input_tokens"],
            output_tokens=values["output_tokens"],
            cached_input_tokens=values["cached_input_tokens"],
            reasoning_tokens=values["reasoning_tokens"],
            aggregation_role="canonical",
            usage_status=values["usage_status"],
            missing_reason=values["missing_reason"],
            label="单次请求",
        ).to_dict())

    def _observe_snapshot(self, data):
        if not self.is_valid_snapshot(data):
            return
        if not self.active:
            self.begin()
        used = count(data.get("used"))
        size = count(data.get("size"))
        self._store_measurement(UsageMeasurement(
            measurement_id=f"s:{self.execution_id}:snapshot:context",
            execution_id=self.execution_id,
            scope="session_snapshot",
            source="runtime_event",
            source_version="acp-usage-update",
            observed_at=_now(),
            aggregation_role="snapshot",
            usage_status="snapshot_only",
            missing_reason="context_occupancy_only",
            label="上下文占用",
            provider_metrics={"context_used": used, "context_size": size},
        ).to_dict())

    @staticmethod
    def is_valid_snapshot(data) -> bool:
        return isinstance(data, dict) and (
            count(data.get("used")) is not None or count(data.get("size")) is not None)

    def _observe_compatibility(self, data):
        detail = data.get("detail") if isinstance(data, dict) else None
        if isinstance(detail, str) and detail:
            self.compatibility.append(detail[:200])
            self.context_refs.append({
                "source": "兼容性", "detail": detail[:200],
                "status": "not_captured", "reference": None})

    def _observe_context(self, data):
        if not isinstance(data, dict):
            return
        source = data.get("source")
        detail = data.get("detail")
        if isinstance(source, str) and source:
            self.context_refs.append({
                "source": source[:40], "detail": str(detail or "")[:300],
                "status": data.get("status") or "business_provided",
                "reference": data.get("reference")})

    def _store_measurement(self, measurement: dict):
        # Same measurement id replaces, so replayed or cumulative events never
        # add a second charge.
        self.measurements[measurement["measurement_id"]] = measurement

    # -- DSH local transcript (branch A evidence, read-only) ------------------
    def enrich_from_transcript(self, deadline: float | None = None) -> bool:
        """Read this execution's DSH session slice; never raises."""
        try:
            if self.runtime != "dsh" or not self.native_id:
                self.enrichment.update(attempted=True, status="skipped", reason="no_native_session")
                return False
            if self.capability.get("measurement_status") != "available":
                self.enrichment.update(attempted=True, status="unavailable",
                                       reason=self.capability.get("reason_code"))
                return False
            result = dsh_transcript.read_session(
                self.native_id, root=dsh_transcript.sessions_root(self.env), deadline=deadline)
            self.enrichment.update(attempted=True, status=result.get("status"),
                                   reason=result.get("reason"))
            if result.get("status") != "ok":
                return False
            start_ms = epoch_ms(self.started_at)
            end_ms = epoch_ms(self.finished_at) or (time.time() * 1000)
            window = (start_ms, end_ms) if start_ms is not None else None
            derived = dsh_transcript.derive_measurements(self.native_id, result["events"], window=window)
            if not derived["measurements"]:
                return False
            for item in derived["measurements"]:
                self._store_measurement(UsageMeasurement(
                    measurement_id=f"m:{self.execution_id}:{item['measurement_id']}",
                    execution_id=self.execution_id,
                    scope="request",
                    source="local_transcript",
                    source_version="session.v4",
                    observed_at=item.get("observed_at"),
                    upstream_request_id=item.get("upstream_request_id"),
                    input_tokens=item.get("input_tokens"),
                    output_tokens=item.get("output_tokens"),
                    cached_input_tokens=item.get("cached_input_tokens"),
                    reasoning_tokens=item.get("reasoning_tokens"),
                    aggregation_role="canonical",
                    usage_status=item.get("usage_status") or "unknown",
                    missing_reason=item.get("missing_reason"),
                    provider_metrics=item.get("provider_metrics"),
                    label=f"请求 {item.get('turn')}.{item.get('step')}",
                    detail={"turn": item.get("turn"), "step": item.get("step"),
                            "request_kind": item.get("request_kind"),
                            "route": item.get("resolved_route")},
                ).to_dict())
            if derived.get("resolved_route"):
                route = derived["resolved_route"]
                self.resolved_model = route.get("model")
                self.model_source = "response"
                self.provider_id = route.get("provider")
                self.provider_label = route.get("provider")
                self.provider_source = "response"
                self.data["model"] = self.resolved_model or self.data.get("model")
            if derived.get("requested_route") and not self.requested_model:
                self.requested_model = derived["requested_route"].get("model")
            self.context_refs.append({
                "source": "DSH 会话记录",
                "detail": f"读到 {derived.get('request_count')} 次请求计量（同一原生会话、按本次执行时间窗）",
                "status": "confirmed_sent",
                "reference": f"dsh-session:{self.native_id}"})
            self.enrichment["found"] = True
            return True
        except Exception:
            LOGGER.warning("Usage ledger: transcript enrichment failed", exc_info=False)
            return False

    # -- persistence ---------------------------------------------------------
    def _execution(self) -> dict:
        duration = None
        if self.begin_monotonic is not None:
            end = time.monotonic()
            duration = max(0, round((end - self.begin_monotonic) * 1000))
        return UsageExecution(
            execution_id=self.execution_id,
            task_id=self.task_id,
            runtime=self.runtime,
            started_at=self.started_at or _now(),
            finished_at=self.finished_at,
            duration_ms=duration,
            execution_status=self.status,
            status_source=self.status_source,
            requested_model=self.requested_model,
            resolved_model=self.resolved_model,
            model_source="response" if self.resolved_model and self.model_source == "response"
            else ("config" if self.requested_model else "unknown"),
            provider_id=self.provider_id,
            provider_label=self.provider_label,
            provider_source=self.provider_source,
            native_session_id=self.native_id or None,
            retry_of=self.retry_of,
            context_refs=self.context_refs,
        ).to_dict()

    def _persist(self):
        execution = self._execution()
        try:
            self.data.update(
                started_at=self.started_at or _now(),
                status=self.status,
                model=self.resolved_model or self.requested_model or self.data.get("model"),
                provider=self.provider_label if self.provider_source == "response" else None,
                provider_id=self.provider_id if self.provider_source == "response" else None,
                contexts=list(self.context_refs),
                v2_execution_id=self.execution_id,
            )
            self.data["model_source"] = execution["model_source"]
            self.data["provider_source"] = execution["provider_source"]
            self.data["native_session_id"] = self.native_id or None
            self.data["execution_status"] = execution["execution_status"]
        except Exception:
            pass
        try:
            self.store.write_bundle(task=self.context, execution=execution,
                                    measurements=list(self.measurements.values()))
        except Exception:
            LOGGER.warning("Usage ledger: V2 write failed", exc_info=False)
        try:
            self.store.save(self.data)
        except Exception:
            LOGGER.warning("Usage ledger: legacy write failed", exc_info=False)

    # -- finish --------------------------------------------------------------
    def finish(self, status):
        try:
            if not self.active:
                return None
            self.status = _STATUS_MAP.get(status, "result_unknown")
            if self.finished_at is None:
                self.finished_at = _now()
            if self.begin_monotonic is None:
                self.begin_monotonic = time.monotonic()
            if self.runtime == "dsh":
                self.enrich_from_transcript(deadline=time.monotonic() + 0.6)
            accounting = execution_accounting(self._execution(), list(self.measurements.values()))
            self.data.update(
                input_tokens=accounting["values"]["input_tokens"],
                output_tokens=accounting["values"]["output_tokens"],
                cached_tokens=accounting["values"]["cached_input_tokens"],
                precision=("actual" if accounting["status"] == "complete"
                           else "partial" if accounting["status"] == "partial" else "unknown"),
                usage_status=accounting["status"],
                missing_reason=accounting.get("missing_reason"),
            )
            self._persist()
            if (self.runtime == "dsh" and self.background
                    and not self.enrichment.get("found")):
                self._schedule_enrichment()
            return self._summary(accounting)
        except Exception:
            LOGGER.warning("Usage ledger: finish failed", exc_info=False)
            return None

    def _schedule_enrichment(self):
        def run():
            try:
                if self.enrich_from_transcript(deadline=time.monotonic() + 5):
                    accounting = execution_accounting(
                        self._execution(), list(self.measurements.values()))
                    self.data.update(
                        input_tokens=accounting["values"]["input_tokens"],
                        output_tokens=accounting["values"]["output_tokens"],
                        cached_tokens=accounting["values"]["cached_input_tokens"],
                        precision=("actual" if accounting["status"] == "complete"
                                   else "partial" if accounting["status"] == "partial" else "unknown"),
                        usage_status=accounting["status"],
                        missing_reason=accounting.get("missing_reason"))
                    self._persist()
            except Exception:
                LOGGER.warning("Usage ledger: background enrichment failed", exc_info=False)

        try:
            threading.Thread(target=run, daemon=True, name="usage-enrich").start()
        except Exception:
            pass

    def _summary(self, accounting) -> str:
        values = accounting["values"]
        status = accounting["status"]
        link = f"#/usage/{self.task_id}"
        if status in ("complete", "partial"):
            parts = []
            if values["input_tokens"] is not None:
                parts.append(f"输入 {values['input_tokens']:,}")
            if values["output_tokens"] is not None:
                parts.append(f"输出 {values['output_tokens']:,}")
            text = " / ".join(parts)
            if status == "partial":
                missing = accounting.get("missing_request_count") or 0
                text += f"（部分已知，{missing} 次请求未计入）" if missing else "（部分已知）"
            return f"模型用量：{text} tokens · 查看记录 {link}"
        if status == "snapshot_only":
            return f"模型用量：仅有会话累计快照，不计入本任务 · 查看记录 {link}"
        return f"模型用量：本次未获取到 token 用量 · 查看记录 {link}"


__all__ = ["UsageTracker", "usage_status_of"]
