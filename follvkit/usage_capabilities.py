"""Per-runtime measurement capability, derived from the installed runtime.

A capability is a statement about what the current integration can observe,
not a promise about the engine's whole product.  ``dsh`` reports
``request``-level measurement only when the local session log is readable with
the installed decoder; otherwise it degrades to ``unknown`` with a reason.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path

from . import dsh_transcript

_DSH_REASONS = {
    "zstd_decoder_missing": "当前环境缺少 zstd 解码器，无法读取 DSH 本地会话记录",
    "session_store_not_found": "未找到 DSH 本地会话目录，无法读取逐请求用量",
    "session_log_not_found": "DSH 会话记录文件不存在（可能已清理）",
    "session_format_unsupported": "DSH 会话记录版本超出当前支持的 v4 格式",
    "corrupt_log": "DSH 会话记录损坏，未读取任何用量",
    "session_log_unreadable": "DSH 会话记录无权读取",
    "session_log_too_large": "DSH 会话记录超过读取上限",
}

_STATIC = {
    "api": {
        "label": "API 直连",
        "measurement": "request",
        "measurement_source": "provider_response",
        "measurement_status": "available",
        "context_snapshot": False,
        "model_identity": "config",
        "limits": [
            "仅当网关在流中返回 usage 时才有数值；端点拒绝 stream_options 时用量为未知，不推断为 0",
            "网关未返回的模型名不补造",
        ],
    },
    "codex": {
        "label": "Codex",
        "measurement": "session_snapshot",
        "measurement_source": "runtime_event",
        "measurement_status": "snapshot_only",
        "context_snapshot": True,
        "model_identity": "unknown",
        "limits": [
            "Codex 只上报会话累计快照，包含此前轮次及可能的外部执行，不计入本任务合计",
            "不通过两个快照相减估算单轮用量",
        ],
    },
    "openclaw": {
        "label": "OpenClaw",
        "measurement": "unknown",
        "measurement_source": None,
        "measurement_status": "unsupported",
        "context_snapshot": False,
        "model_identity": "unknown",
        "limits": ["当前适配层未提供 token 用量事件", "执行结果仍记录，用量显示为未获取"],
    },
    "opencode": {
        "label": "OpenCode",
        "measurement": "unknown",
        "measurement_source": None,
        "measurement_status": "unsupported",
        "context_snapshot": False,
        "model_identity": "unknown",
        "limits": ["ACP v1 事件不含逐请求 token 用量"],
    },
    "acp": {
        "label": "通用 ACP",
        "measurement": "context_snapshot",
        "measurement_source": "runtime_event",
        "measurement_status": "snapshot_only",
        "context_snapshot": True,
        "model_identity": "unknown",
        "limits": ["ACP 的 usage_update 只表示上下文占用（used/size），不是本任务消耗"],
    },
    "hermes": {
        "label": "Hermes",
        "measurement": "unknown",
        "measurement_source": None,
        "measurement_status": "unsupported",
        "context_snapshot": False,
        "model_identity": "unknown",
        "limits": ["当前适配层未提供 token 用量事件"],
    },
}


def _find_version(env: dict | None = None) -> str | None:
    environment = dict(os.environ if env is None else env)
    override = (environment.get("FOLLVKIT_DSH_VERSION") or "").strip()
    if override:
        return override
    try:
        from .harnesses.dsh import dsh_launch
        command, _needs_electron = dsh_launch(environment)
    except Exception:
        return None
    for argument in command:
        path = Path(str(argument))
        if path.name == "bin.js" and path.parent.name == "lib":
            manifest = path.parent.parent / "package.json"
            if manifest.is_file():
                try:
                    data = json.loads(manifest.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                version = data.get("version")
                if isinstance(version, str) and version:
                    return version
    return None


def dsh_capability(env: dict | None = None) -> dict:
    root = dsh_transcript.sessions_root(env)
    version = _find_version(env)
    decoder = dsh_transcript.decoder_available()
    store_present = root.is_dir()
    if not decoder:
        status, reason = "unavailable", "zstd_decoder_missing"
    elif not store_present:
        status, reason = "unavailable", "session_store_not_found"
    else:
        status, reason = "available", None
    capability = {
        "label": "DeepSeek Harness",
        "engine": "DeepSeek Harness",
        "engine_version": version,
        "measurement": "request" if status == "available" else "unknown",
        "measurement_source": "local_transcript" if status == "available" else None,
        "measurement_status": status,
        "context_snapshot": True,
        "model_identity": "response" if status == "available" else "config",
        "reason": _DSH_REASONS.get(reason) if reason else None,
        "reason_code": reason,
        "sessions_dir": str(root),
        "limits": [
            "覆盖 FollvKit 通过 ACP 发起的 DSH 执行；DSH 桌面端其它会话不在本页统计范围",
            "读取本地 session.v4 记录中的 usage 与响应确认路由，只保留计量元数据，不保留提示词或正文",
            "记录版本变化时报告不支持采集，而不是猜测字段",
            "ACP 的 usage_update 仅作为上下文占用单独展示，不计入任务合计",
        ],
    }
    return capability


def build(env: dict | None = None) -> dict:
    runtimes = {name: {**value, "key": name} for name, value in _STATIC.items()}
    runtimes["dsh"] = {**dsh_capability(env), "key": "dsh"}
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "runtimes": runtimes,
        "notes": [
            "能力描述的是当前接入可观察到的数据，不是引擎全部能力。",
            "未知不等于 0；部分已知只展示已确认部分并给出未计入次数。",
        ],
    }


def runtime(runtime: str, env: dict | None = None) -> dict:
    capability = build(env)["runtimes"].get(runtime)
    if capability is not None:
        return capability
    return {
        "key": runtime,
        "label": runtime,
        "measurement": "unknown",
        "measurement_source": None,
        "measurement_status": "unsupported",
        "context_snapshot": False,
        "model_identity": "unknown",
        "reason": "未知执行引擎，未接入用量采集",
        "reason_code": "unknown_runtime",
        "limits": [],
    }
