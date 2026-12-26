"""DSH local session reader: evidence, window attribution and safe degradation."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from follvkit import dsh_transcript

FIXTURES = Path(__file__).parent / "fixtures" / "dsh"
EXPECTED = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))


def fixture_root() -> Path:
    return FIXTURES / "sessions"


def session_dir(kind: str = "") -> Path:
    base = fixture_root() / "--fixture-workspace--"
    return base / kind if kind else base / EXPECTED["session_id"]


def test_reads_fixture_and_projects_metadata_only():
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=fixture_root())
    assert result["status"] == "ok"
    assert result["source_version"] == "v4"
    assert result["events"]
    dumped = json.dumps(result["events"], ensure_ascii=False)
    # No prompt, message or reasoning content may survive projection.
    assert "[fixture text removed]" not in dumped
    for event in result["events"]:
        assert event["type"] in dsh_transcript.RELEVANT_TYPES


def test_window_attribution_matches_expected_totals():
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=fixture_root())
    derived = dsh_transcript.derive_measurements(
        EXPECTED["session_id"], result["events"], window=tuple(EXPECTED["turn_window_ms"]))
    expected = EXPECTED["first_two_turns"]
    assert derived["turn_count"] == expected["turn_count"]
    assert derived["request_count"] == expected["request_count"]
    assert derived["missing_requests"] == expected["missing_requests"]
    assert sum(m["input_tokens"] for m in derived["measurements"]) == expected["input_tokens"]
    assert sum(m["output_tokens"] for m in derived["measurements"]) == expected["output_tokens"]
    assert sum(m["cached_input_tokens"] or 0 for m in derived["measurements"]) == expected["cached_input_tokens"]
    assert derived["execution_status"] == expected["execution_status"]
    assert derived["resolved_route"]["model"] == expected["resolved_model"]
    assert derived["resolved_route"]["provider"] == expected["resolved_provider"]


def test_all_turns_without_window():
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=fixture_root())
    derived = dsh_transcript.derive_measurements(EXPECTED["session_id"], result["events"])
    assert derived["turn_count"] == EXPECTED["all_turns"]["turn_count"]
    assert derived["request_count"] == EXPECTED["all_turns"]["request_count"]


def test_cached_bucket_is_not_added_to_prompt_twice():
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=fixture_root())
    derived = dsh_transcript.derive_measurements(
        EXPECTED["session_id"], result["events"], window=(EXPECTED["turn_window_ms"][0], EXPECTED["turn_window_ms"][1]))
    second = [m for m in derived["measurements"] if m["turn"] == 1 and m["step"] == 2][0]
    # 2217 uncached + 11776 cached == 13993 prompt tokens, reported once.
    assert second["input_tokens"] == 13993
    assert second["cached_input_tokens"] == 11776


def test_failed_attempt_usage_is_kept():
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=fixture_root())
    derived = dsh_transcript.derive_measurements(
        EXPECTED["session_id"], result["events"], window=(EXPECTED["turn_window_ms"][0], EXPECTED["turn_window_ms"][1]))
    attempts = [m for m in derived["measurements"] if m["request_kind"] == "attempt"]
    assert len(attempts) == 1
    assert attempts[0]["input_tokens"] == 500
    assert derived["execution_status"] == "failed"


def test_torn_tail_keeps_complete_frames(tmp_path):
    torn = session_dir("torn") / "session.v4.jsonl.zstd"
    root = tmp_path
    target = root / "group" / EXPECTED["session_id"] / "session.v4.jsonl.zstd"
    target.parent.mkdir(parents=True)
    shutil.copy(torn, target)
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=root)
    assert result["status"] == "ok"
    assert result["torn_frame"] is True
    derived = dsh_transcript.derive_measurements(EXPECTED["session_id"], result["events"])
    assert derived["request_count"] == EXPECTED["all_turns"]["request_count"]


def test_unsupported_format_is_reported_not_guessed(tmp_path):
    source = session_dir("future") / "session.v4.jsonl.zstd"
    target = tmp_path / "g" / EXPECTED["session_id"] / "session.v4.jsonl.zstd"
    target.parent.mkdir(parents=True)
    shutil.copy(source, target)
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=tmp_path)
    assert result["status"] == "unsupported"
    assert result["reason"] == "session_format_unsupported"
    assert result["events"] == []


def test_identity_mismatch_is_corrupt(tmp_path):
    source = session_dir("mismatch") / "session.v4.jsonl.zstd"
    target = tmp_path / "g" / EXPECTED["session_id"] / "session.v4.jsonl.zstd"
    target.parent.mkdir(parents=True)
    shutil.copy(source, target)
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=tmp_path)
    assert result["status"] == "corrupt"
    assert result["reason"] == "session_id_mismatch"


def test_missing_session_is_missing(tmp_path):
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=tmp_path)
    assert result["status"] == "missing"


def test_invalid_ids_are_rejected():
    assert dsh_transcript.locate_session("../../etc/passwd", fixture_root()) is None
    assert dsh_transcript.locate_session("", fixture_root()) is None


def test_corrupt_bytes_are_reported(tmp_path):
    target = tmp_path / "g" / EXPECTED["session_id"] / "session.v4.jsonl.zstd"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"not a zstd frame at all")
    result = dsh_transcript.read_session(EXPECTED["session_id"], root=tmp_path)
    assert result["status"] == "corrupt"


def test_normalize_usage_rejects_inconsistent_total():
    assert dsh_transcript._normalize_usage(
        {"inputTokens": 10, "outputTokens": 5, "totalTokens": 999}) is None
    assert dsh_transcript._normalize_usage(
        {"inputTokens": True, "outputTokens": 5}) is None
    assert dsh_transcript._normalize_usage(
        {"inputTokens": -1, "outputTokens": 5}) is None


def test_decoder_declares_availability():
    assert dsh_transcript.decoder_available() is True
