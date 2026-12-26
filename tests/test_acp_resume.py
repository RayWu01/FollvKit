import asyncio

import pytest

from follvkit.harnesses.acp import ACPAdapter
from follvkit.harnesses.base import HarnessError


class StubRPC:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    async def call(self, method, params):
        self.calls.append((method, params))
        return self.payload


def test_resume_extension_is_used_when_load_is_absent():
    rpc = StubRPC({"configOptions": [{"id": "model"}]})
    result = asyncio.run(ACPAdapter().restore_session(
        rpc, {"sessionCapabilities": {"resume": {}}}, {"cwd": "/work"}, "s1"))
    assert rpc.calls == [("session/resume", {"cwd": "/work", "sessionId": "s1"})]
    assert result == {"configOptions": [{"id": "model"}]}


def test_load_session_still_preferred_when_advertised():
    rpc = StubRPC({"sessionId": "s1"})
    asyncio.run(ACPAdapter().restore_session(
        rpc, {"loadSession": True, "sessionCapabilities": {"resume": {}}},
        {"cwd": "/work"}, "s1"))
    assert rpc.calls[0][0] == "session/load"


def test_agent_without_load_or_resume_fails_closed():
    with pytest.raises(HarnessError, match="不支持历史续接"):
        asyncio.run(ACPAdapter().restore_session(StubRPC({}), {}, {"cwd": "/"}, "s1"))


def test_resume_cannot_swap_native_session():
    with pytest.raises(HarnessError, match="不会替换"):
        asyncio.run(ACPAdapter().restore_session(
            StubRPC({"sessionId": "other"}), {"sessionCapabilities": {"resume": {}}},
            {"cwd": "/"}, "s1"))
