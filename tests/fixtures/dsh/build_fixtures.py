"""Build the sanitized DSH session fixtures used by the usage tests.

Run: .venv/bin/python tests/fixtures/dsh/build_fixtures.py

The fixtures keep the real event shapes and accounting numbers but replace
every text/content field with a placeholder, so they can be committed and
replayed without carrying prompt or reasoning content.
"""
from __future__ import annotations

import json
from pathlib import Path

import zstandard

HERE = Path(__file__).resolve().parent
SESSION_ID = "11111111-2222-4333-8444-555555555555"
T0 = 1_796_000_000_000


def message(turn, step, seq, *, input_tokens, output_tokens, cache_read=None,
            cache_write=None, total=None, provider="fixture-provider",
            model="fixture/model-1", response_id=None, interrupted=False):
    usage = {"inputTokens": input_tokens, "outputTokens": output_tokens}
    if cache_read is not None:
        usage["cacheReadTokens"] = cache_read
    if cache_write is not None:
        usage["cacheWriteTokens"] = cache_write
    if total is None:
        total = input_tokens + (cache_read or 0) + (cache_write or 0) + output_tokens
    usage["totalTokens"] = total
    data = {
        "turn": turn,
        "step": step,
        "message": {
            "id": f"msg-{turn}-{step}",
            "content": [{"type": "text", "text": "[fixture text removed]"}],
            "source": {
                "kind": "model",
                "provider": provider,
                "model": model,
                "replayState": {
                    "response": {
                        "kind": "pi-ai", "version": 2,
                        "provider": provider, "model": model,
                        "responseId": response_id or f"resp-{turn}-{step}",
                        "stopReason": "stop",
                    },
                    "blocks": [{"type": "text", "text": "[fixture text removed]"}],
                },
            },
        },
        "stream": [],
        "usage": usage,
    }
    if interrupted:
        data["interrupted"] = True
    return {"type": "assistant/message", "seq": seq, "time": T0 + seq * 100, "data": data}


def attempt(turn, step, seq, *, input_tokens, output_tokens):
    total = input_tokens + output_tokens
    return {
        "type": "assistant/attempt", "seq": seq, "time": T0 + seq * 100,
        "data": {
            "turn": turn, "step": step,
            "stream": [{"type": "chunk", "time": T0, "chunk": {
                "type": "usage",
                "usage": {"inputTokens": input_tokens, "outputTokens": output_tokens,
                          "totalTokens": total},
            }}],
        },
    }


def turn(turn_number, *, reason="completed", start_seq=0):
    events = [
        {"type": "turn/start", "seq": start_seq, "time": T0 + start_seq * 100,
         "data": {"turn": turn_number}},
    ]
    return events


def end(turn_number, seq, *, reason="completed"):
    return {"type": "turn/end", "seq": seq, "time": T0 + seq * 100,
            "data": {"turn": turn_number, "reason": {"kind": reason}}}


def session_events():
    events = [{
        "type": "session", "version": 4, "id": SESSION_ID, "createdAt": T0,
        "cwd": "/tmp/fixture-workspace", "isSeeded": False, "delegationDepth": 0,
    }]
    events.append({"type": "request/header", "seq": 1, "time": T0 + 100,
                   "data": {"header": {"config": {"provider": "fixture-provider",
                                                   "model": "fixture/model-1"}}}})
    # Turn 1: two completed requests, the second one mostly cache reads.
    events.append({"type": "turn/start", "seq": 2, "time": T0 + 200, "data": {"turn": 1}})
    events.append({"type": "step/start", "seq": 3, "time": T0 + 300,
                   "data": {"turn": 1, "step": 1}})
    events.append(message(1, 1, 4, input_tokens=11832, output_tokens=526))
    events.append({"type": "step/end", "seq": 5, "time": T0 + 500,
                   "data": {"turn": 1, "step": 1}})
    events.append({"type": "step/start", "seq": 6, "time": T0 + 600,
                   "data": {"turn": 1, "step": 2}})
    events.append(message(1, 2, 7, input_tokens=2217, output_tokens=541, cache_read=11776))
    events.append({"type": "step/end", "seq": 8, "time": T0 + 800,
                   "data": {"turn": 1, "step": 2}})
    events.append(end(1, 9, reason="completed"))
    # Turn 2: one failed attempt (no message) then a failed turn end.
    events.append({"type": "turn/start", "seq": 10, "time": T0 + 1000, "data": {"turn": 2}})
    events.append({"type": "step/start", "seq": 11, "time": T0 + 1100,
                   "data": {"turn": 2, "step": 1}})
    events.append(attempt(2, 1, 12, input_tokens=500, output_tokens=100))
    events.append(end(2, 13, reason="error"))
    # Turn 3 is outside the first window; used to prove window isolation.
    events.append({"type": "turn/start", "seq": 14, "time": T0 + 100_000,
                   "data": {"turn": 3}})
    events.append({"type": "step/start", "seq": 15, "time": T0 + 100_100,
                   "data": {"turn": 3, "step": 1}})
    events.append(message(3, 1, 16, input_tokens=999, output_tokens=99))
    events.append(end(3, 17, reason="completed"))
    return events


def _frame(text: str, checksum: bool = True) -> bytes:
    params = None
    if checksum:
        params = zstandard.ZstdCompressionParameters.from_level(3, write_checksum=1)
    return zstandard.ZstdCompressor(compression_params=params).compress(text.encode("utf-8"))


def build():
    events = session_events()
    lines = [json.dumps(event, ensure_ascii=False) + "\n" for event in events]
    # Multiple frames mirror DSH's appended batches.
    chunks = [lines[:4], lines[4:10], lines[10:]]
    payload = b"".join(_frame("".join(chunk)) for chunk in chunks if chunk)

    root = HERE / "sessions"
    target = root / "--fixture-workspace--" / SESSION_ID / "session.v4.jsonl.zstd"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(payload)

    # A torn tail (start of another frame) must not invalidate earlier frames.
    torn = root / "--fixture-workspace--" / "torn" / "session.v4.jsonl.zstd"
    torn.parent.mkdir(parents=True, exist_ok=True)
    torn.write_bytes(payload + _frame("".join(lines))[:12])

    # Same session id, wrong format version -> unsupported, never guessed.
    unsupported = root / "--fixture-workspace--" / "future" / "session.v4.jsonl.zstd"
    unsupported.parent.mkdir(parents=True, exist_ok=True)
    future = dict(events[0], version=9)
    unsupported.write_bytes(_frame(json.dumps(future) + "\n"))

    # Identity mismatch must be reported as corrupt, not attributed to the caller.
    mismatch = root / "--fixture-workspace--" / "mismatch" / "session.v4.jsonl.zstd"
    mismatch.parent.mkdir(parents=True, exist_ok=True)
    other = dict(events[0], id="99999999-8888-4777-8666-555555555555")
    mismatch.write_bytes(_frame(json.dumps(other) + "\n"))

    expected = {
        "session_id": SESSION_ID,
        "fixture_root": str(root),
        "turn_window_ms": [T0, T0 + 5000],
        "first_two_turns": {
            "turn_count": 2,
            "request_count": 3,
            "missing_requests": 0,
            "input_tokens": 11832 + (2217 + 11776) + 500,
            "output_tokens": 526 + 541 + 100,
            "cached_input_tokens": 11776,
            "execution_status": "failed",
            "resolved_model": "fixture/model-1",
            "resolved_provider": "fixture-provider",
        },
        "all_turns": {"turn_count": 3, "request_count": 4},
    }
    (HERE / "expected.json").write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")
    print("wrote", target)


if __name__ == "__main__":
    build()
