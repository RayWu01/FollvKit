"""DeepSeek Harness detection and ACP launch resolution."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

from follvkit.harnesses import describe
from follvkit.harnesses import dsh
from follvkit.harnesses.dsh import _acp_profile_patch
from follvkit.harnesses.base import RunRequest
from follvkit.harnesses.discovery import find_cli


def _make_desktop_app(root: Path) -> Path:
    app = root / "DeepSeek Harness.app"
    node = app / "Contents" / "MacOS" / "DeepSeek Harness"
    node.parent.mkdir(parents=True)
    node.write_text("#!/bin/sh\n", encoding="utf-8")
    asar = app / "Contents" / "Resources" / "app.asar"
    asar.parent.mkdir(parents=True)
    asar.write_bytes(b"asar")
    return app


def _make_executable(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(0o755)
    return path


posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX executable permissions")


@posix_only
def test_dsh_path_cli_wins_over_desktop(tmp_path, monkeypatch):
    binary = _make_executable(tmp_path / "bin" / "dsh")
    app = _make_desktop_app(tmp_path)
    monkeypatch.setattr(dsh, "DESKTOP_APPS", (str(app),))
    command, electron = dsh.dsh_launch({"PATH": str(tmp_path / "bin"), "HOME": str(tmp_path)})
    assert command == (str(binary), "acp")
    assert electron is False


def test_dsh_falls_back_to_desktop_app(tmp_path, monkeypatch):
    app = _make_desktop_app(tmp_path)
    monkeypatch.setattr(dsh, "DESKTOP_APPS", (str(app),))
    command, electron = dsh.dsh_launch({"PATH": str(tmp_path / "empty"), "HOME": str(tmp_path)})
    assert electron is True
    assert command[-1] == "acp"
    assert command[0].endswith("Contents/MacOS/DeepSeek Harness")
    assert "app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" in command[1]


@posix_only
def test_dsh_override_points_at_binary(tmp_path):
    binary = _make_executable(tmp_path / "custom-dsh")
    command, electron = dsh.dsh_launch(
        {"PATH": "", "HOME": str(tmp_path), "FOLLVKIT_DSH_BIN": str(binary)})
    assert command == (str(binary), "acp")
    assert electron is False


@posix_only
def test_discovery_finds_cli_outside_path(tmp_path):
    binary = _make_executable(tmp_path / ".local" / "bin" / "codex")
    assert find_cli("codex", {"PATH": "", "HOME": str(tmp_path)}) == binary


def test_describe_reports_dsh(tmp_path, monkeypatch):
    app = _make_desktop_app(tmp_path)
    monkeypatch.setattr(dsh, "DESKTOP_APPS", (str(app),))
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("FOLLVKIT_DSH_BIN", raising=False)
    assert describe("dsh")["installed"] is True


def test_dsh_sets_electron_shim_for_desktop_launch(tmp_path, monkeypatch):
    app = _make_desktop_app(tmp_path)
    monkeypatch.setattr(dsh, "DESKTOP_APPS", (str(app),))
    captured: dict = {}

    async def fake_run(self, request, emit, ask, bind):
        captured["env"] = request.env
        captured["command"] = request.command

    monkeypatch.setattr("follvkit.harnesses.acp.ACPAdapter.run", fake_run)
    request = RunRequest("hi", Path("/"), {"PATH": str(tmp_path / "empty"), "HOME": str(tmp_path)})
    asyncio.run(dsh.DSHAdapter().run(request, None, None, None))
    assert captured["env"]["ELECTRON_RUN_AS_NODE"] == "1"
    assert captured["command"][-1] == "acp"


def test_agent_order_puts_detected_engines_before_chat_only(monkeypatch):
    import web.app as web

    monkeypatch.setattr(
        web.harnesses, "describe",
        lambda runtime: {"id": runtime, "label": runtime,
                         "installed": runtime in ("dsh", "api")})
    ids = [agent["id"] for agent in web._ordered_agents()]
    assert ids[0] == "dsh"
    assert ids.index("dsh") < ids.index("api") < ids.index("codex")


def _write_profile(home: Path, provider: str, model: str = "m1") -> None:
    profile = home / "profiles" / "desktop" / "cordis.patch.yml"
    profile.parent.mkdir(parents=True, exist_ok=True)
    profile.write_text(
        "- id: llm-pi-ai\n"
        "  name: \"@deepseek-ai/dsh-llm-pi-ai\"\n"
        "  config:\n"
        "    providers:\n"
        f"      {provider}:\n"
        "        apiKeyEnv: MY_GATEWAY_KEY\n"
        "        baseURL: https://gateway.example/v1\n"
        "- id: agent-default-model\n"
        "  config:\n"
        f"    provider: {provider}\n"
        f"    model: {model}\n",
        encoding="utf-8")


def test_acp_patch_reuses_custom_provider_without_secrets(tmp_path):
    home = tmp_path / "home"
    _write_profile(home, "my-gw")
    cwd = tmp_path / "work"
    cwd.mkdir()
    patch = _acp_profile_patch(cwd, {"HOME": str(tmp_path), "DSH_HOME": str(home)})
    assert patch is not None and patch.is_file()
    text = patch.read_text(encoding="utf-8")
    assert "provider: my-gw" in text and "model: m1" in text
    assert "apiKeyEnv: MY_GATEWAY_KEY" in text
    assert patch.stat().st_mode & 0o777 == 0o600


def test_acp_patch_skips_official_provider(tmp_path):
    home = tmp_path / "home"
    _write_profile(home, "deepseek-official")
    cwd = tmp_path / "work"
    cwd.mkdir()
    assert _acp_profile_patch(cwd, {"DSH_HOME": str(home)}) is None


def test_acp_patch_absent_without_profile(tmp_path):
    cwd = tmp_path / "work"
    cwd.mkdir()
    assert _acp_profile_patch(cwd, {"DSH_HOME": str(tmp_path / "missing")}) is None
