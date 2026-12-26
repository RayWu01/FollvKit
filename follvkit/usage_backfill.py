"""Historical backfill of DSH usage onto legacy ledger rows.

Only two pieces of evidence are used: the native session id stored when the
harness bound the session, and the execution's own time window inside that
session.  Titles, prompt text and "close in time" are never used to attribute
usage.

Dry-run is the default.  ``--apply`` first makes a consistent SQLite backup
(there is no raw file copy), then writes measurements with stable ids so a
second run replaces instead of adding.
"""
from __future__ import annotations

import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from . import dsh_transcript
from .usage_models import UsageMeasurement, epoch_ms
from .usage_store import UsageStore, project_legacy_measurement

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def resolve_binding(sessions_dir: Path, session_key: str) -> tuple[str | None, str | None]:
    digest = hashlib.sha256((session_key or "").encode("utf-8")).hexdigest()
    path = sessions_dir / "harness" / f"{digest}.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None
    if not isinstance(data, dict):
        return None, None
    runtime = data.get("runtime") if isinstance(data.get("runtime"), str) else None
    native = data.get("native_id") if isinstance(data.get("native_id"), str) else None
    return runtime, native


def _sum_known(values: list) -> int | None:
    known = [value for value in values if isinstance(value, int) and not isinstance(value, bool) and value >= 0]
    return sum(known) if known else None


def _measurements_for(record: dict, native: str, derived: dict) -> list[dict]:
    execution_id = f"legacy:{record.get('id')}"
    measurements = []
    for item in derived["measurements"]:
        measurements.append(UsageMeasurement(
            measurement_id=f"m:{execution_id}:{item['measurement_id']}",
            execution_id=execution_id,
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
    return measurements


def build_plan(store_path: Path, *, sessions_dir: Path, transcript_root: Path) -> dict:
    store = UsageStore(store_path)
    records = store.legacy_records()
    items: list[dict] = []
    skipped: list[dict] = []
    for record in records:
        record_id = str(record.get("id") or "")
        if record.get("v2_execution_id"):
            continue  # already represented by the V2 tracker
        if project_legacy_measurement(record) is not None:
            skipped.append({"id": record_id, "reason": "legacy_counts_present"})
            continue
        runtime, native = resolve_binding(sessions_dir, record.get("session") or "")
        if runtime != "dsh" or not native:
            skipped.append({"id": record_id, "reason": "no_native_session"})
            continue
        started = epoch_ms(record.get("started_at"))
        duration = record.get("duration_ms")
        if started is None or not isinstance(duration, int) or duration <= 0:
            skipped.append({"id": record_id, "reason": "no_execution_window"})
            continue
        result = dsh_transcript.read_session(native, root=transcript_root)
        if result.get("status") != "ok":
            skipped.append({"id": record_id, "reason": result.get("reason") or "session_unreadable"})
            continue
        derived = dsh_transcript.derive_measurements(
            native, result["events"], window=(started, started + duration))
        if not derived["measurements"]:
            skipped.append({"id": record_id, "reason": "no_turn_in_window"})
            continue
        items.append({
            "record_id": record_id,
            "session": record.get("session"),
            "native_session_id": native,
            "turn_count": derived["turn_count"],
            "request_count": derived["request_count"],
            "input_tokens": _sum_known([m["input_tokens"] for m in derived["measurements"]]),
            "output_tokens": _sum_known([m["output_tokens"] for m in derived["measurements"]]),
            "execution_status": derived["execution_status"],
            "resolved_model": (derived.get("resolved_route") or {}).get("model"),
            "resolved_provider": (derived.get("resolved_route") or {}).get("provider"),
            "measurements": _measurements_for(record, native, derived),
        })
    return {"store": store, "items": items, "skipped": skipped, "total_records": len(records)}


def apply_plan(plan: dict, *, backup_dir: Path) -> dict:
    store: UsageStore = plan["store"]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup = Path(backup_dir) / f"usage-{stamp}.sqlite3"
    store.backup_to(backup)
    written = 0
    for item in plan["items"]:
        store.write_measurements(item["measurements"])
        written += len(item["measurements"])
    return {"backup": str(backup), "records": len(plan["items"]), "measurements": written}


def _print(plan: dict, applied: dict | None) -> None:
    items = plan["items"]
    skipped = plan["skipped"]
    total_requests = sum(item["request_count"] for item in items)
    coverage = sum(1 for item in items if item["request_count"])
    print(f"用量回填：读取旧记录 {plan['total_records']} 条，可补齐 {len(items)} 条，"
          f"共 {total_requests} 次请求。")
    print(f"匹配依据：绑定时保存的原生会话 ID + 该次执行的时间窗；不按标题或“时间相近”猜测。")
    for item in items[:20]:
        model = item["resolved_model"] or "模型未确认"
        print(f"  {item['record_id'][:12]}  {item['turn_count']} 轮 / {item['request_count']} 请求  "
              f"输入 {item['input_tokens']} / 输出 {item['output_tokens']}  {model}")
    if len(items) > 20:
        print(f"  …… 其余 {len(items) - 20} 条略")
    if skipped:
        reasons: dict[str, int] = {}
        for item in skipped:
            reasons[item["reason"]] = reasons.get(item["reason"], 0) + 1
        print("未能补齐：" + "；".join(f"{reason} × {count}" for reason, count in reasons.items()))
    if applied:
        print(f"已写入 {applied['measurements']} 条计量记录，覆盖 {applied['records']} 条旧记录。")
        print(f"一致性备份：{applied['backup']}")
        print("回滚方式：关闭 Web 后，用备份文件替换 outputs/_usage/usage.sqlite3（旧 records 表未被改动）。")
    else:
        print("当前为 dry-run，未写入任何数据。确认无误后加 --apply 执行（会先备份）。")


def run_cli(*, store_path: Path | None = None, sessions_dir: Path | None = None,
            transcript_root: Path | None = None, apply: bool = False,
            backup_dir: Path | None = None) -> int:
    store_path = store_path or PROJECT_ROOT / "outputs" / "_usage" / "usage.sqlite3"
    sessions_dir = sessions_dir or PROJECT_ROOT / "outputs" / "_sessions"
    transcript_root = transcript_root or dsh_transcript.sessions_root()
    backup_dir = backup_dir or store_path.parent / "backups"
    plan = build_plan(store_path, sessions_dir=sessions_dir, transcript_root=transcript_root)
    applied = apply_plan(plan, backup_dir=backup_dir) if apply else None
    _print(plan, applied)
    return 0
