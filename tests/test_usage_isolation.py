"""Storage failure isolation: a broken ledger must not fail the run or hold a lock."""
from __future__ import annotations

import asyncio
import sqlite3

import web.app as web
from follvkit.harnesses.base import Descriptor
from follvkit.usage_store import UsageStore


class FakeDSH:
    descriptor = Descriptor("dsh", "DeepSeek Harness", "ACP v1", "")

    async def run(self, request, emit, ask, bind):
        bind("native-session-isolation")
        emit("usage", '{"prompt_tokens": 100, "completion_tokens": 20}')
        emit("token", "ok")


def test_usage_storage_failure_does_not_break_the_run_or_leak_the_lock(monkeypatch):
    monkeypatch.setattr(web, "_chat_backend", lambda sk: "dsh")
    monkeypatch.setattr(web, "_harness_settings",
                        lambda: {"models": {}, "sandbox": "workspace-write"})
    monkeypatch.setattr(web.harnesses, "adapter", lambda runtime: FakeDSH())

    def broken(self, *args, **kwargs):
        raise sqlite3.OperationalError("readonly database")

    monkeypatch.setattr(UsageStore, "write_bundle", broken)
    monkeypatch.setattr(UsageStore, "save", broken)

    async def scenario():
        events = []
        result = await web._run_harness_chat(
            web.ChatRequest(message="hello", sessionId="sk-isolation"),
            "sk-isolation", "hello", "dsh",
            {"models": {}, "sandbox": "workspace-write"},
            lambda kind, text: events.append((kind, text)), timeout=10)
        return result, events, web._session_lock("sk-isolation").locked()

    result, events, locked = asyncio.run(scenario())
    assert result == "ok"
    assert locked is False, "统计写入失败不能阻止会话锁释放"
    assert "sk-isolation" not in web._RUNNING_CHAT
    # The user still sees a usage summary, and it never invents numbers on failure.
    summaries = [text for kind, text in events if kind == "activity" and "模型用量" in text]
    assert summaries, "对话结束仍应给出用量摘要"
    assert "#/usage/" in summaries[-1]
