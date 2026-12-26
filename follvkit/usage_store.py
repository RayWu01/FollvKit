"""Local usage ledger. Metadata only, never prompts, content or credentials.

The original ``records`` table is kept untouched as the legacy fact table.
V2 adds ``usage_tasks`` / ``usage_executions`` / ``usage_measurements`` /
``usage_meta`` additively; legacy rows are projected at read time, so the first
page load never rewrites history.
"""
from __future__ import annotations

import json
import logging
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .usage_models import (
    UsageExecution, UsageMeasurement, UsageTaskContext, usage_status_of, count,
)

LOGGER = logging.getLogger(__name__)

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS records (
           id TEXT PRIMARY KEY,
           started_at TEXT NOT NULL,
           data TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS usage_started ON records(started_at)",
    """CREATE TABLE IF NOT EXISTS usage_tasks (
           task_id TEXT PRIMARY KEY,
           operation TEXT NOT NULL,
           object_title TEXT,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           data TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS usage_executions (
           execution_id TEXT PRIMARY KEY,
           task_id TEXT NOT NULL,
           runtime TEXT NOT NULL,
           started_at TEXT NOT NULL,
           execution_status TEXT NOT NULL,
           native_session_id TEXT,
           legacy_record_id TEXT,
           updated_at TEXT NOT NULL,
           data TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS usage_exec_task ON usage_executions(task_id)",
    "CREATE INDEX IF NOT EXISTS usage_exec_started ON usage_executions(started_at)",
    "CREATE INDEX IF NOT EXISTS usage_exec_runtime ON usage_executions(runtime)",
    "CREATE INDEX IF NOT EXISTS usage_exec_legacy ON usage_executions(legacy_record_id)",
    """CREATE TABLE IF NOT EXISTS usage_measurements (
           measurement_id TEXT PRIMARY KEY,
           execution_id TEXT NOT NULL,
           scope TEXT NOT NULL,
           source TEXT NOT NULL,
           observed_at TEXT,
           updated_at TEXT NOT NULL,
           data TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS usage_meas_exec ON usage_measurements(execution_id)",
    "CREATE INDEX IF NOT EXISTS usage_meas_scope ON usage_measurements(scope)",
    """CREATE TABLE IF NOT EXISTS usage_meta (
           key TEXT PRIMARY KEY,
           value TEXT NOT NULL,
           updated_at TEXT NOT NULL)""",
)

_MISSING_MODEL_PLACEHOLDERS = frozenset({
    "引擎默认模型（未返回名称）", "引擎默认模型", "未知", "unknown",
})


def normalize_usage(raw):
    """Backward-compatible tuple (input, output, cached) from a provider usage dict."""
    from .usage_models import normalize_provider_usage
    values = normalize_provider_usage(raw if isinstance(raw, dict) else {})
    return values["input_tokens"], values["output_tokens"], values["cached_input_tokens"]


def _legacy_status(record: dict) -> tuple[str, str]:
    status = record.get("status")
    if status == "completed":
        return "completed", "legacy"
    if status == "failed":
        return "failed", "legacy"
    if status == "cancelled":
        return "cancelled", "legacy"
    # A legacy running row has no runner confirmation: never claim success.
    return "result_unknown", "legacy"


def _legacy_operation(record: dict) -> str:
    session = record.get("session") or ""
    title = record.get("title") or ""
    stage = record.get("stage") or ""
    if session.startswith("bdlab-") or "爆款拆解" in title or "爆款拆解" in stage:
        return "breakdown"
    if title == "对话任务":
        return "chat"
    return "operation_other"


def _finished_at(record: dict) -> str | None:
    started = record.get("started_at")
    duration = count(record.get("duration_ms"))
    if not started or duration is None:
        return None
    try:
        parsed = datetime.fromisoformat(str(started).replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return datetime.fromtimestamp(parsed.timestamp() + duration / 1000, tz=timezone.utc).isoformat()


def project_legacy_record(record: dict) -> tuple[dict | None, dict | None]:
    """Map one legacy row onto a V2 execution + task without inventing detail.

    Rows written by the V2 tracker carry ``v2_execution_id`` and are already
    present in ``usage_executions``; projecting them again would duplicate the
    execution, so they are skipped here.
    """
    if record.get("v2_execution_id"):
        return None, None
    record_id = str(record.get("id") or "")
    execution_id = f"legacy:{record_id}"
    legacy_task = record.get("task_id")
    task_id = legacy_task if isinstance(legacy_task, str) and legacy_task else execution_id
    operation = _legacy_operation(record)
    status, status_source = _legacy_status(record)
    model = record.get("model")
    if not isinstance(model, str) or model in _MISSING_MODEL_PLACEHOLDERS:
        model = None
    persona = record.get("persona") if isinstance(record.get("persona"), str) else None
    trigger = "user" if record.get("trigger") == "用户操作" else "unknown"
    context_refs = []
    for item in record.get("contexts") or []:
        if not isinstance(item, dict) or not isinstance(item.get("source"), str):
            continue
        detail = item.get("detail") if isinstance(item.get("detail"), str) else None
        context_refs.append({
            "source": item["source"],
            "detail": detail,
            # Only an explicit "not visible" note is treated as not captured;
            # everything else was supplied by the business entry point.
            "status": "not_captured" if detail and "不可见" in detail else "business_provided",
            "reference": None,
        })
    execution = UsageExecution(
        execution_id=execution_id,
        task_id=task_id,
        runtime=record.get("runtime") or "unknown",
        started_at=record.get("started_at") or "1970-01-01T00:00:00+00:00",
        finished_at=_finished_at(record),
        duration_ms=count(record.get("duration_ms")),
        execution_status=status,
        status_source=status_source,
        # A legacy row only ever held the configured name.
        requested_model=model,
        resolved_model=None,
        model_source="config" if model else "unknown",
        provider_id=None,
        provider_label=None,
        provider_source="unknown",
        legacy_record_id=record_id,
        context_refs=context_refs,
    ).to_dict()
    labels = {
        "breakdown": "爆款拆解",
        "chat": "对话",
        "operation_other": "内容生成（旧记录未细分）",
    }
    task = {
        "task_id": task_id,
        "operation": operation,
        "label": labels.get(operation, "旧记录"),
        "object_title": None,
        "object_ref": None,
        "source_kind": "breakdown" if operation == "breakdown" else "chat" if operation == "chat" else "other",
        "source_id": record.get("session") if isinstance(record.get("session"), str) else None,
        "account_id": None,
        "persona_id": persona,
        "trigger": trigger,
        "parent_task_id": None,
        "retry_of": None,
        "legacy": True,
    }
    return execution, task


def project_legacy_measurement(record: dict) -> dict | None:
    """Project a legacy row that already carries token counts into a measurement.

    Used only when a legacy row actually holds counts (old API-direct rows).
    A null count stays null.  The precision flag is not treated as proof.
    """
    record_id = str(record.get("id") or "")
    if not record_id:
        return None
    input_tokens = count(record.get("input_tokens"))
    output_tokens = count(record.get("output_tokens"))
    cached = count(record.get("cached_tokens"))
    if input_tokens is None and output_tokens is None and cached is None:
        return None
    return UsageMeasurement(
        measurement_id=f"legacy:{record_id}:canonical",
        execution_id=f"legacy:{record_id}",
        scope="execution",
        source="legacy",
        source_version="records.v1",
        observed_at=record.get("started_at"),
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cached_input_tokens=cached,
        aggregation_role="canonical",
        usage_status=usage_status_of(input_tokens, output_tokens),
        missing_reason=None,
        label="旧记录汇总",
    ).to_dict()


class UsageStore:
    def __init__(self, path: Path):
        self.path = Path(path)

    # -- connection / schema -------------------------------------------------
    def connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=5)
        for statement in SCHEMA:
            db.execute(statement)
        return db

    def health(self) -> dict:
        try:
            db = self.connect()
            try:
                db.execute("SELECT 1").fetchone()
            finally:
                db.close()
        except (OSError, sqlite3.Error) as error:
            LOGGER.warning("Usage ledger unavailable: %s", type(error).__name__)
            return {"ok": False, "reason": "ledger_unavailable"}
        return {"ok": True, "reason": None}

    # -- legacy write path (kept for compatibility) --------------------------
    def save(self, record):
        data = {"input_tokens": None, "output_tokens": None, "cached_tokens": None, **record}
        db = self.connect()
        try:
            with db:
                db.execute(
                    "INSERT INTO records VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                    (data["id"], data["started_at"], json.dumps(data, ensure_ascii=False)))
        finally:
            db.close()

    def query(self, start, end):
        db = self.connect()
        try:
            return [json.loads(row[0]) for row in db.execute(
                "SELECT data FROM records WHERE started_at >= ? AND started_at < ? "
                "ORDER BY started_at DESC", (start, end))]
        finally:
            db.close()

    # -- v2 writes -----------------------------------------------------------
    def upsert_task(self, task: dict) -> None:
        context = UsageTaskContext(
            task_id=task.get("task_id") or "",
            operation=task.get("operation") or "operation_other",
            object_ref=task.get("object_ref"),
            object_title=task.get("object_title"),
            source_kind=task.get("source_kind") or "other",
            source_id=task.get("source_id"),
            account_id=task.get("account_id"),
            persona_id=task.get("persona_id"),
            trigger=task.get("trigger") or "unknown",
            parent_task_id=task.get("parent_task_id"),
            retry_of=task.get("retry_of"),
            operation_label=task.get("label"),
        ).to_dict()
        now = context.get("created_at") or _now()
        db = self.connect()
        try:
            with db:
                db.execute(
                    "INSERT INTO usage_tasks (task_id, operation, object_title, created_at, updated_at, data) "
                    "VALUES (?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET "
                    "operation=excluded.operation, object_title=excluded.object_title, "
                    "updated_at=excluded.updated_at, data=excluded.data",
                    (context["task_id"], context["operation"], context.get("object_title"),
                     now, now, json.dumps(context, ensure_ascii=False)))
        finally:
            db.close()

    def upsert_execution(self, execution: dict) -> None:
        value = _execution_row(execution)
        db = self.connect()
        try:
            with db:
                db.execute(
                    "INSERT INTO usage_executions (execution_id, task_id, runtime, started_at, "
                    "execution_status, native_session_id, legacy_record_id, updated_at, data) "
                    "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(execution_id) DO UPDATE SET "
                    "task_id=excluded.task_id, runtime=excluded.runtime, started_at=excluded.started_at, "
                    "execution_status=excluded.execution_status, "
                    "native_session_id=excluded.native_session_id, "
                    "legacy_record_id=excluded.legacy_record_id, updated_at=excluded.updated_at, "
                    "data=excluded.data",
                    (value["execution_id"], value["task_id"], value["runtime"], value["started_at"],
                     value["execution_status"], value.get("native_session_id"),
                     value.get("legacy_record_id"), _now(),
                     json.dumps(value, ensure_ascii=False)))
        finally:
            db.close()

    def upsert_measurement(self, measurement: dict) -> None:
        value = _measurement_row(measurement)
        db = self.connect()
        try:
            with db:
                db.execute(
                    "INSERT INTO usage_measurements (measurement_id, execution_id, scope, source, "
                    "observed_at, updated_at, data) VALUES (?,?,?,?,?,?,?) "
                    "ON CONFLICT(measurement_id) DO UPDATE SET execution_id=excluded.execution_id, "
                    "scope=excluded.scope, source=excluded.source, observed_at=excluded.observed_at, "
                    "updated_at=excluded.updated_at, data=excluded.data",
                    (value["measurement_id"], value["execution_id"], value["scope"],
                     value["source"], value.get("observed_at"), _now(),
                     json.dumps(value, ensure_ascii=False)))
        finally:
            db.close()

    def write_bundle(self, *, task: dict | None, execution: dict,
                     measurements: list[dict] | None = None) -> None:
        """One execution plus its measurements in a single transaction.

        A statistics failure must never surface as a generation failure, so
        this raises only ``sqlite3.Error``/``OSError`` for callers to contain.
        """
        db = self.connect()
        try:
            with db:
                if task is not None:
                    context = UsageTaskContext(
                        task_id=task.get("task_id") or "",
                        operation=task.get("operation") or "operation_other",
                        object_ref=task.get("object_ref"),
                        object_title=task.get("object_title"),
                        source_kind=task.get("source_kind") or "other",
                        source_id=task.get("source_id"),
                        account_id=task.get("account_id"),
                        persona_id=task.get("persona_id"),
                        trigger=task.get("trigger") or "unknown",
                        parent_task_id=task.get("parent_task_id"),
                        retry_of=task.get("retry_of"),
                        operation_label=task.get("label"),
                    ).to_dict()
                    now = _now()
                    db.execute(
                        "INSERT INTO usage_tasks (task_id, operation, object_title, created_at, updated_at, data) "
                        "VALUES (?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET "
                        "operation=excluded.operation, object_title=excluded.object_title, "
                        "updated_at=excluded.updated_at, data=excluded.data",
                        (context["task_id"], context["operation"], context.get("object_title"),
                         now, now, json.dumps(context, ensure_ascii=False)))
                value = _execution_row(execution)
                db.execute(
                    "INSERT INTO usage_executions (execution_id, task_id, runtime, started_at, "
                    "execution_status, native_session_id, legacy_record_id, updated_at, data) "
                    "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(execution_id) DO UPDATE SET "
                    "task_id=excluded.task_id, runtime=excluded.runtime, started_at=excluded.started_at, "
                    "execution_status=excluded.execution_status, "
                    "native_session_id=excluded.native_session_id, "
                    "legacy_record_id=excluded.legacy_record_id, updated_at=excluded.updated_at, "
                    "data=excluded.data",
                    (value["execution_id"], value["task_id"], value["runtime"], value["started_at"],
                     value["execution_status"], value.get("native_session_id"),
                     value.get("legacy_record_id"), _now(), json.dumps(value, ensure_ascii=False)))
                for measurement in measurements or []:
                    stored = _measurement_row(measurement)
                    db.execute(
                        "INSERT INTO usage_measurements (measurement_id, execution_id, scope, source, "
                        "observed_at, updated_at, data) VALUES (?,?,?,?,?,?,?) "
                        "ON CONFLICT(measurement_id) DO UPDATE SET execution_id=excluded.execution_id, "
                        "scope=excluded.scope, source=excluded.source, observed_at=excluded.observed_at, "
                        "updated_at=excluded.updated_at, data=excluded.data",
                        (stored["measurement_id"], stored["execution_id"], stored["scope"],
                         stored["source"], stored.get("observed_at"), _now(),
                         json.dumps(stored, ensure_ascii=False)))
        finally:
            db.close()

    # -- v2 reads ------------------------------------------------------------
    def load_range(self, start: str, end: str) -> dict:
        """Executions inside [start, end) plus their measurements and tasks."""
        db = self.connect()
        try:
            executions = []
            for (raw,) in db.execute(
                    "SELECT data FROM usage_executions WHERE started_at >= ? AND started_at < ? "
                    "ORDER BY started_at DESC", (start, end)):
                executions.append(json.loads(raw))
            legacy_rows = [json.loads(row[0]) for row in db.execute(
                "SELECT data FROM records WHERE started_at >= ? AND started_at < ? "
                "ORDER BY started_at DESC", (start, end))]
        finally:
            db.close()

        tasks: dict[str, dict] = {}
        legacy_measurements: list[dict] = []
        for record in legacy_rows:
            execution, task = project_legacy_record(record)
            if execution is None or task is None:
                continue
            executions.append(execution)
            tasks.setdefault(task["task_id"], task)
            projected = project_legacy_measurement(record)
            if projected is not None:
                legacy_measurements.append(projected)

        execution_ids = [item["execution_id"] for item in executions]
        measurements = self._load_measurements(execution_ids)
        measurements.extend(legacy_measurements)
        for task in self._load_tasks([item["task_id"] for item in executions]).values():
            tasks[task["task_id"]] = task
        for item in executions:
            tasks.setdefault(item["task_id"], {
                "task_id": item["task_id"], "operation": "legacy_unknown",
                "trigger": "unknown", "label": "旧记录",
            })
        executions.sort(key=lambda item: item.get("started_at") or "", reverse=True)
        return {"executions": executions, "measurements": measurements, "tasks": tasks}

    def load_task(self, task_id: str) -> dict | None:
        """Task detail independent of any date range (deep links keep working)."""
        db = self.connect()
        try:
            executions = [json.loads(raw) for (raw,) in db.execute(
                "SELECT data FROM usage_executions WHERE task_id = ? "
                "ORDER BY started_at ASC", (task_id,))]
            task_row = db.execute("SELECT data FROM usage_tasks WHERE task_id = ?",
                                  (task_id,)).fetchone()
        finally:
            db.close()
        task = json.loads(task_row[0]) if task_row else None
        if not executions:
            legacy = self._legacy_by_task(task_id)
            if not legacy:
                return None
            executions = [item[0] for item in legacy]
            task = task or legacy[0][1]
        measurements = self._load_measurements([item["execution_id"] for item in executions])
        if task is None:
            task = {"task_id": task_id, "operation": "legacy_unknown", "trigger": "unknown",
                    "label": "旧记录"}
        return {"task": task, "executions": executions, "measurements": measurements}

    def _legacy_by_task(self, task_id: str) -> list[tuple[dict, dict]]:
        db = self.connect()
        try:
            rows = [json.loads(row[0]) for row in db.execute("SELECT data FROM records ORDER BY started_at DESC")]
        finally:
            db.close()
        found = []
        for record in rows:
            execution, task = project_legacy_record(record)
            if execution is None or task is None:
                continue
            if task["task_id"] == task_id:
                found.append((execution, task))
        if not found and task_id.startswith("legacy:"):
            legacy_id = task_id.split(":", 1)[1]
            for record in rows:
                if str(record.get("id")) == legacy_id:
                    projected = project_legacy_record(record)
                    return [projected] if projected[0] is not None else []
        return found

    def latest_execution_id(self, task_id: str) -> str | None:
        if not task_id:
            return None
        db = self.connect()
        try:
            row = db.execute(
                "SELECT execution_id FROM usage_executions WHERE task_id = ? "
                "ORDER BY started_at DESC LIMIT 1", (task_id,)).fetchone()
            return row[0] if row else None
        finally:
            db.close()

    def legacy_records(self) -> list[dict]:
        db = self.connect()
        try:
            return [json.loads(row[0]) for row in db.execute(
                "SELECT data FROM records ORDER BY started_at ASC")]
        finally:
            db.close()

    def _load_measurements(self, execution_ids: list[str]) -> list[dict]:
        if not execution_ids:
            return []
        unique = list(dict.fromkeys(execution_ids))
        db = self.connect()
        try:
            found: list[dict] = []
            for index in range(0, len(unique), 400):
                chunk = unique[index:index + 400]
                placeholders = ",".join("?" for _ in chunk)
                found.extend(json.loads(row[0]) for row in db.execute(
                    f"SELECT data FROM usage_measurements WHERE execution_id IN ({placeholders}) "
                    "ORDER BY observed_at ASC, measurement_id ASC", chunk))
            return found
        finally:
            db.close()

    def _load_tasks(self, task_ids: list[str]) -> dict[str, dict]:
        if not task_ids:
            return {}
        unique = list(dict.fromkeys(task_ids))
        db = self.connect()
        try:
            tasks: dict[str, dict] = {}
            for index in range(0, len(unique), 400):
                chunk = unique[index:index + 400]
                placeholders = ",".join("?" for _ in chunk)
                for (raw,) in db.execute(
                        f"SELECT data FROM usage_tasks WHERE task_id IN ({placeholders})", chunk):
                    task = json.loads(raw)
                    tasks[task["task_id"]] = task
            return tasks
        finally:
            db.close()

    # -- meta ----------------------------------------------------------------
    def write_measurements(self, measurements: list[dict]) -> None:
        """Insert measurements only (used by historical backfill).

        Legacy rows stay the projected execution; no V2 execution row is added,
        so the old record is never duplicated.
        """
        if not measurements:
            return
        rows = [_measurement_row(item) for item in measurements]
        db = self.connect()
        try:
            with db:
                for stored in rows:
                    db.execute(
                        "INSERT INTO usage_measurements (measurement_id, execution_id, scope, source, "
                        "observed_at, updated_at, data) VALUES (?,?,?,?,?,?,?) "
                        "ON CONFLICT(measurement_id) DO UPDATE SET execution_id=excluded.execution_id, "
                        "scope=excluded.scope, source=excluded.source, observed_at=excluded.observed_at, "
                        "updated_at=excluded.updated_at, data=excluded.data",
                        (stored["measurement_id"], stored["execution_id"], stored["scope"],
                         stored["source"], stored.get("observed_at"), _now(),
                         json.dumps(stored, ensure_ascii=False)))
        finally:
            db.close()

    def set_meta(self, key: str, value) -> None:
        db = self.connect()
        try:
            with db:
                db.execute(
                    "INSERT INTO usage_meta (key, value, updated_at) VALUES (?,?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                    (key, json.dumps(value, ensure_ascii=False), _now()))
        finally:
            db.close()

    def get_meta(self, key: str):
        db = self.connect()
        try:
            row = db.execute("SELECT value FROM usage_meta WHERE key = ?", (key,)).fetchone()
            return json.loads(row[0]) if row else None
        finally:
            db.close()

    def backup_to(self, target: Path) -> None:
        """Consistent SQLite backup (WAL aware), never a raw file copy."""
        target = Path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        source = self.connect()
        destination = sqlite3.connect(target)
        try:
            source.backup(destination)
        finally:
            destination.close()
            source.close()


_EXECUTION_FIELDS = frozenset(UsageExecution.__dataclass_fields__)
_MEASUREMENT_FIELDS = frozenset(UsageMeasurement.__dataclass_fields__)


def _execution_row(value: dict) -> dict:
    row = UsageExecution(**{k: v for k, v in value.items() if k in _EXECUTION_FIELDS}).to_dict()
    if not row["execution_id"] or not row["task_id"]:
        raise ValueError("execution row requires execution_id and task_id")
    return row


def _measurement_row(value: dict) -> dict:
    row = UsageMeasurement(**{k: v for k, v in value.items() if k in _MEASUREMENT_FIELDS}).to_dict()
    if not row["measurement_id"] or not row["execution_id"]:
        raise ValueError("measurement row requires measurement_id and execution_id")
    return row


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()
