"""Read-only token usage from DeepSeek Harness' own session log.

DSH's ACP bridge only forwards context occupancy (`usage_update`), not the
per-request token counts that DSH already persisted.  The persisted session
log does carry them: every committed ``assistant/message`` event has a
``usage`` object (inputTokens/outputTokens/cacheReadTokens/...) and the
response-confirmed route in ``message.source``.

This module reads that local artifact without ever writing to it and without
retaining prompt, message or reasoning text.  Only allowlisted metadata is
projected out of each line; the file is decoded frame by frame so a torn final
frame (a run still being flushed) never invalidates earlier frames.

The format is version-gated: the header must say ``version: 4`` and match the
native session id, otherwise the source reports ``unsupported`` instead of
guessing.  A missing decoder or an unreadable file degrades to ``unknown``;
it never invents a count.
"""
from __future__ import annotations

import json
import os
import re
import struct
import time
from pathlib import Path

ZSTD_MAGIC = 0xFD2FB528
SESSION_FILE = "session.v4.jsonl.zstd"
SESSION_FORMAT_VERSION = 4
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_LINES = 400_000
# Header/event types whose payload we project.  Everything else is skipped
# without materialising its (potentially large) content.
RELEVANT_TYPES = frozenset({
    "session", "turn/start", "turn/end", "step/start", "step/end",
    "assistant/message", "assistant/attempt", "llm/retry", "llm/retry-started",
    "request/header", "request/context",
})
_SESSION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class TranscriptError(Exception):
    """Stable, user-safe reason string; never carries file content."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


def sessions_root(env: dict | None = None) -> Path:
    """DSH session store root, honouring DSH_HOME / an explicit override."""
    environment = dict(os.environ if env is None else env)
    override = (environment.get("FOLLVKIT_DSH_SESSIONS_DIR") or "").strip()
    if override:
        return Path(override).expanduser()
    home = (environment.get("DSH_HOME") or "").strip()
    base = Path(home).expanduser() if home else Path(
        environment.get("HOME") or Path.home()) / ".dsh"
    return base / "sessions"


def decoder_available() -> bool:
    try:
        import zstandard  # noqa: F401
    except Exception:  # pragma: no cover - environment dependent
        return False
    return True


def scan_frames(buffer: bytes, max_frames: int | None = None) -> tuple[list[tuple[int, int]], int | None]:
    """Return complete zstd frame ranges plus the start of a torn final frame.

    Ported from DSH's own structural scanner so a partially flushed run still
    yields every complete frame before it.
    """
    frames: list[tuple[int, int]] = []
    offset = 0
    total = len(buffer)
    while offset < total:
        start = offset
        if total - offset < 4:
            return frames, start
        if struct.unpack_from("<I", buffer, offset)[0] != ZSTD_MAGIC:
            raise TranscriptError("corrupt_log", f"bad frame magic at {offset}")
        offset += 4
        if offset == total:
            return frames, start
        descriptor = buffer[offset]
        offset += 1
        if descriptor & 0x18:
            raise TranscriptError("corrupt_log", "reserved frame header bit")
        content_size_flag = descriptor >> 6
        single_segment = (descriptor & 0x20) != 0
        checksum = (descriptor & 0x04) != 0
        dictionary_flag = descriptor & 0x03
        dictionary_bytes = 4 if dictionary_flag == 3 else dictionary_flag
        content_size_bytes = (1 if single_segment else 0) if content_size_flag == 0 else 1 << content_size_flag
        remaining = (0 if single_segment else 1) + dictionary_bytes + content_size_bytes
        if total - offset < remaining:
            return frames, start
        offset += remaining
        while True:
            if total - offset < 3:
                return frames, start
            block_header = int.from_bytes(buffer[offset:offset + 3], "little")
            offset += 3
            last_block = (block_header & 1) != 0
            block_type = (block_header >> 1) & 0x03
            block_size = block_header >> 3
            if block_type == 0x03:
                raise TranscriptError("corrupt_log", "reserved block type")
            payload = 1 if block_type == 0x01 else block_size
            if total - offset < payload:
                return frames, start
            offset += payload
            if last_block:
                break
        if checksum:
            if total - offset < 4:
                return frames, start
            offset += 4
        frames.append((start, offset))
        if max_frames is not None and len(frames) >= max_frames:
            return frames, None
    return frames, None


def decode_frames(buffer: bytes, frames: list[tuple[int, int]], *, deadline: float | None = None) -> list[str]:
    """Decode complete frames into JSONL lines, bounded by an optional deadline."""
    import zstandard
    lines: list[str] = []
    for start, end in frames:
        if deadline is not None and time.monotonic() > deadline:
            raise TranscriptError("deadline_exceeded")
        try:
            # Frames are written without a declared content size (streamed
            # batches), so decode through a streaming object rather than the
            # size-requiring one-shot API.
            text = zstandard.ZstdDecompressor().decompressobj().decompress(
                buffer[start:end]).decode("utf-8", "replace")
        except zstandard.ZstdError as error:  # pragma: no cover - corrupt input
            raise TranscriptError("corrupt_log", str(error)[:200]) from None
        lines.extend(text.splitlines())
        if len(lines) > MAX_LINES:
            raise TranscriptError("log_too_large")
    return lines


def _safe_count(value) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def _usage_from_stream(stream) -> dict | None:
    """Last ``usage`` chunk of a compacted assistant stream, when present."""
    if not isinstance(stream, list):
        return None
    for record in reversed(stream):
        if not isinstance(record, dict) or record.get("type") != "chunk":
            continue
        chunk = record.get("chunk")
        if isinstance(chunk, dict) and chunk.get("type") == "usage":
            usage = chunk.get("usage")
            return usage if isinstance(usage, dict) else None
    return None


def _route_of(message) -> dict | None:
    """Response-confirmed route: DSH stamps provider/model on the message source."""
    if not isinstance(message, dict):
        return None
    source = message.get("source")
    if not isinstance(source, dict) or source.get("kind") != "model":
        return None
    provider = source.get("provider")
    model = source.get("model")
    if not isinstance(provider, str) or not isinstance(model, str) or not model:
        return None
    return {"provider": provider[:120], "model": model[:160]}


def _request_id_of(message) -> str | None:
    if not isinstance(message, dict):
        return None
    source = message.get("source")
    if not isinstance(source, dict):
        return None
    replay = source.get("replayState")
    if not isinstance(replay, dict):
        return None
    response = replay.get("response")
    if not isinstance(response, dict):
        return None
    request_id = response.get("responseId")
    return request_id[:200] if isinstance(request_id, str) and request_id else None


def project_event(line: str) -> dict | None:
    """Project one JSONL line onto allowlisted metadata, or None to skip it.

    Content-bearing fields are never returned; only accounting identity,
    counts, route and turn boundaries survive.
    """
    stripped = line.lstrip()
    if not stripped.startswith("{"):
        return None
    # Cheap type peek keeps large user/agent payload lines out of json.loads.
    match = re.match(r'\{"type":"([^\"]{1,40})"', stripped)
    if match:
        event_type = match.group(1)
        if event_type not in RELEVANT_TYPES:
            return None
    elif len(stripped) > 4 * 1024 * 1024:
        return None
    try:
        event = json.loads(stripped)
    except (ValueError, RecursionError):
        return None
    if not isinstance(event, dict):
        return None
    event_type = event.get("type")
    if not isinstance(event_type, str) or event_type not in RELEVANT_TYPES:
        return None
    data = event.get("data") if isinstance(event.get("data"), dict) else {}
    projected: dict = {"type": event_type}
    for key in ("seq", "time"):
        if isinstance(event.get(key), int) and not isinstance(event.get(key), bool):
            projected[key] = event[key]
    if event_type == "session":
        projected["version"] = event.get("version")
        projected["id"] = event.get("id") if isinstance(event.get("id"), str) else None
        projected["cwd"] = event.get("cwd") if isinstance(event.get("cwd"), str) else None
        return projected
    for key in ("turn", "step"):
        value = data.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            projected[key] = value
    if event_type == "turn/end":
        reason = data.get("reason")
        projected["end_reason"] = reason.get("kind") if isinstance(reason, dict) else None
    if event_type == "request/context":
        projected["context"] = {
            "provider": data.get("provider") if isinstance(data.get("provider"), str) else None,
            "model": data.get("model") if isinstance(data.get("model"), str) else None,
            "context_window": _safe_count(data.get("contextWindow")),
        }
    if event_type == "request/header":
        header = data.get("header")
        config = header.get("config") if isinstance(header, dict) else None
        if isinstance(config, dict):
            projected["config"] = {
                "provider": config.get("provider") if isinstance(config.get("provider"), str) else None,
                "model": config.get("model") if isinstance(config.get("model"), str) else None,
            }
    if event_type in ("assistant/message", "assistant/attempt"):
        usage = data.get("usage")
        if not isinstance(usage, dict):
            usage = _usage_from_stream(data.get("stream"))
        projected["usage"] = _normalize_usage(usage)
        route = _route_of(data.get("message"))
        if route is not None:
            projected["route"] = route
        request_id = _request_id_of(data.get("message"))
        if request_id:
            projected["request_id"] = request_id
        projected["interrupted"] = data.get("interrupted") is True
    return projected


def _normalize_usage(usage) -> dict | None:
    """DSH token buckets: inputTokens excludes the cache-read/write buckets.

    The exact ``totalTokens`` check below is DSH's own consistency rule; a
    contradiction yields None instead of an optimistic number.
    """
    if not isinstance(usage, dict):
        return None
    input_tokens = _safe_count(usage.get("inputTokens"))
    output_tokens = _safe_count(usage.get("outputTokens"))
    if input_tokens is None or output_tokens is None:
        return None
    cache_read = _safe_count(usage.get("cacheReadTokens"))
    cache_write = _safe_count(usage.get("cacheWriteTokens"))
    reasoning = _safe_count(usage.get("reasoningTokens"))
    total = _safe_count(usage.get("totalTokens"))
    if reasoning is not None and reasoning > output_tokens:
        return None
    prompt = input_tokens + (cache_read or 0) + (cache_write or 0)
    if total is not None and total != prompt + output_tokens:
        return None
    return {
        "input_tokens": prompt,
        "output_tokens": output_tokens,
        "cached_input_tokens": cache_read,
        "reasoning_tokens": reasoning,
        "provider_metrics": {
            "cache_write_tokens": cache_write,
            "uncached_input_tokens": input_tokens,
            "declared_total_tokens": total,
        },
    }


def locate_session(native_id: str, root: Path | None = None) -> Path | None:
    """Find ``<root>/<cwd-group>/<native_id>/session.v4.jsonl.zstd``.

    The cwd group is encoded by DSH; scanning one level avoids re-implementing
    that escaping and still resolves sessions recorded under a previous root.
    """
    if not native_id or not _SESSION_ID.match(native_id):
        return None
    base = root or sessions_root()
    try:
        groups = list(os.scandir(base))
    except OSError:
        return None
    for group in groups:
        try:
            if not group.is_dir(follow_symlinks=False):
                continue
            candidate = Path(group.path) / native_id / SESSION_FILE
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return None


def _session_status(reason_kind: str | None) -> tuple[str, str | None]:
    return {
        "completed": ("completed", None),
        "aborted": ("cancelled", "turn_aborted"),
        "blocked": ("failed", "turn_blocked"),
        "error": ("failed", "turn_error"),
        "max-tokens": ("completed", "max_tokens"),
        "orphaned": ("result_unknown", "turn_orphaned"),
    }.get(reason_kind or "", ("result_unknown", "turn_end_unknown"))


def read_session(native_id: str, *, root: Path | None = None,
                 deadline: float | None = None) -> dict:
    """Read and project one DSH session log (metadata only).

    Returns a dict with stable ``status`` values:
    ``ok`` / ``unsupported`` / ``missing`` / ``unavailable`` / ``corrupt``.
    """
    if not decoder_available():
        return {"status": "unavailable", "reason": "zstd_decoder_missing",
                "source_version": None, "events": []}
    path = locate_session(native_id, root)
    if path is None:
        return {"status": "missing", "reason": "session_log_not_found",
                "source_version": None, "events": []}
    try:
        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            return {"status": "unavailable", "reason": "session_log_too_large",
                    "source_version": None, "events": []}
        buffer = path.read_bytes()
        frames, torn = scan_frames(buffer)
        lines = decode_frames(buffer, frames, deadline=deadline)
    except OSError:
        return {"status": "unavailable", "reason": "session_log_unreadable",
                "source_version": None, "events": []}
    except TranscriptError as error:
        return {"status": "corrupt", "reason": error.reason,
                "source_version": None, "events": []}

    events: list[dict] = []
    header: dict | None = None
    for line in lines:
        projected = project_event(line)
        if projected is None:
            continue
        if projected["type"] == "session":
            if header is None:
                header = projected
            continue
        events.append(projected)

    if header is None:
        return {"status": "corrupt", "reason": "session_header_missing",
                "source_version": None, "events": []}
    if header.get("version") != SESSION_FORMAT_VERSION:
        return {"status": "unsupported", "reason": "session_format_unsupported",
                "source_version": f"v{header.get('version')}", "events": []}
    if header.get("id") != native_id:
        return {"status": "corrupt", "reason": "session_id_mismatch",
                "source_version": "v4", "events": []}
    return {
        "status": "ok",
        "reason": None,
        "source_version": "v4",
        "torn_frame": torn is not None,
        "events": events,
        "cwd": header.get("cwd"),
    }


def derive_measurements(native_id: str, events: list[dict], *,
                        window: tuple[float, float] | None = None) -> dict:
    """Fold projected events into per-request measurements for one window.

    One ``assistant/message`` is one step's completed request; one
    ``assistant/attempt`` is a failed/retried request that committed no
    message.  They are mutually exclusive per step, so summing both never
    double counts a single request.

    ``window`` is an inclusive epoch-millisecond range over ``turn/start.time``;
    it separates two executions that re-used one native session.
    """
    turns: dict[int, dict] = {}
    ordered: list[dict] = []
    requested: dict | None = None
    for event in events:
        kind = event["type"]
        if kind == "request/header" and isinstance(event.get("config"), dict):
            config = event["config"]
            if config.get("model"):
                requested = {"provider": config.get("provider"), "model": config["model"]}
            continue
        if kind == "turn/start":
            turn = event.get("turn")
            if not isinstance(turn, int):
                continue
            turns[turn] = {"turn": turn, "start_ms": event.get("time"),
                           "end_ms": None, "end_reason": None, "requests": []}
            continue
        if kind == "turn/end":
            turn = turns.get(event.get("turn"))
            if turn is not None:
                turn["end_ms"] = event.get("time")
                turn["end_reason"] = event.get("end_reason")
            continue
        if kind in ("assistant/message", "assistant/attempt"):
            turn = turns.get(event.get("turn"))
            if turn is None:
                continue
            usage = event.get("usage")
            request = {
                "turn": event.get("turn"),
                "step": event.get("step"),
                "kind": "message" if kind == "assistant/message" else "attempt",
                "seq": event.get("seq"),
                "request_id": event.get("request_id"),
                "route": event.get("route"),
                "interrupted": bool(event.get("interrupted")),
                "usage": usage,
            }
            turn["requests"].append(request)

    selected: list[dict] = []
    for turn in turns.values():
        if window is not None:
            start_ms = turn.get("start_ms")
            if not isinstance(start_ms, (int, float)):
                continue
            if not (window[0] - 5000 <= start_ms <= window[1] + 5000):
                continue
        selected.append(turn)
    selected.sort(key=lambda item: (item.get("start_ms") or 0, item["turn"]))

    measurements: list[dict] = []
    missing = 0
    from datetime import datetime, timezone

    def observed_at(turn: dict) -> str | None:
        start_ms = turn.get("start_ms")
        if not isinstance(start_ms, (int, float)):
            return None
        return datetime.fromtimestamp(start_ms / 1000, tz=timezone.utc).isoformat()

    for turn in selected:
        for index, request in enumerate(turn["requests"]):
            usage = request["usage"]
            if usage is None:
                missing += 1
                measurements.append({
                    "measurement_id": f"tx:{native_id}:t{turn['turn']}:s{request['step']}:{index}",
                    "turn": turn["turn"], "step": request["step"],
                    "scope": "request", "source": "local_transcript",
                    "usage_status": "unknown", "missing_reason": "request_usage_absent",
                    "input_tokens": None, "output_tokens": None,
                    "cached_input_tokens": None, "reasoning_tokens": None,
                    "aggregation_role": "canonical",
                    "provider_metrics": None,
                    "upstream_request_id": request["request_id"],
                    "observed_at": observed_at(turn),
                    "resolved_route": request["route"],
                    "request_kind": request["kind"],
                    "interrupted": request["interrupted"],
                })
                continue
            complete = usage["input_tokens"] is not None and usage["output_tokens"] is not None
            measurements.append({
                "measurement_id": f"tx:{native_id}:t{turn['turn']}:s{request['step']}:{index}",
                "turn": turn["turn"], "step": request["step"],
                "scope": "request", "source": "local_transcript",
                "usage_status": "complete" if complete else "partial",
                "missing_reason": None,
                "input_tokens": usage["input_tokens"],
                "output_tokens": usage["output_tokens"],
                "cached_input_tokens": usage["cached_input_tokens"],
                "reasoning_tokens": usage["reasoning_tokens"],
                "aggregation_role": "canonical",
                "provider_metrics": usage["provider_metrics"],
                "upstream_request_id": request["request_id"],
                "observed_at": observed_at(turn),
                "resolved_route": request["route"],
                "request_kind": request["kind"],
                "interrupted": request["interrupted"],
            })

    statuses = [_session_status(turn.get("end_reason"))[0] for turn in selected]
    if not statuses:
        status = "result_unknown"
        status_reason = "no_turn_in_window"
    elif all(value == "completed" for value in statuses):
        status = "completed"
        status_reason = next((_session_status(t.get("end_reason"))[1] for t in selected
                              if _session_status(t.get("end_reason"))[1]), None)
    elif any(value == "failed" for value in statuses):
        status = "failed"
        status_reason = "turn_failed"
    elif any(value == "cancelled" for value in statuses):
        status = "cancelled"
        status_reason = "turn_cancelled"
    else:
        status = "result_unknown"
        status_reason = "turn_end_unknown"

    routes = [m["resolved_route"] for m in measurements if m.get("resolved_route")]
    resolved = routes[-1] if routes else None
    known_usage = any(m["usage_status"] in ("complete", "partial") for m in measurements)
    return {
        "turns": selected,
        "measurements": measurements,
        "missing_requests": missing,
        "execution_status": status,
        "status_reason": status_reason,
        "resolved_route": resolved,
        "requested_route": requested,
        "has_usage": known_usage,
        "turn_count": len(selected),
        "request_count": len(measurements),
    }
