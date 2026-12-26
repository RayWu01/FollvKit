"""Locate agent CLIs even when the Web server was launched without a login shell.

GUI launchers (Finder, Dock, Electron, launchd) often inherit a minimal PATH that
misses the directories npm, Homebrew and version managers install into. Probing a
short list of well-known install locations lets FollvKit detect an already installed
CLI without asking the user to configure anything.
"""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path


def _version_key(name: str) -> tuple[int, ...]:
    parts = re.findall(r"\d+", name)
    return tuple(int(part) for part in parts[:3]) or (0,)


def _candidate_dirs(env: dict[str, str]) -> list[Path]:
    home = Path(env.get("HOME") or Path.home())
    dirs = [
        home / ".local" / "bin",
        home / ".npm-global" / "bin",
        home / "bin",
        home / "Library" / "pnpm",
        home / ".bun" / "bin",
        home / ".cargo" / "bin",
        home / ".volta" / "bin",
        home / ".asdf" / "shims",
        Path("/opt/homebrew/bin"),
        Path("/usr/local/bin"),
    ]
    nvm = home / ".nvm" / "versions" / "node"
    try:
        versions = sorted((path for path in nvm.iterdir() if path.is_dir()),
                          key=lambda path: _version_key(path.name), reverse=True)
    except OSError:
        versions = []
    dirs.extend(path / "bin" for path in versions)
    # Respect a managed runtime (uv/pnpm/asdf) that puts CLIs beside its own node.
    for key in ("PNPM_HOME", "BUN_INSTALL", "VOLTA_HOME"):
        value = (env.get(key) or "").strip()
        if not value:
            continue
        root = Path(value)
        dirs.extend([root, root / "bin"])
    result = []
    seen = set()
    for directory in dirs:
        try:
            resolved = directory.expanduser()
        except RuntimeError:
            continue
        key = str(resolved)
        if key in seen:
            continue
        seen.add(key)
        if resolved.is_dir():
            result.append(resolved)
    return result


def _is_executable(path: Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)


def _override_key(name: str) -> str:
    return "FOLLVKIT_" + re.sub(r"[^A-Z0-9]", "_", name.upper()) + "_BIN"


def find_cli(name: str, env: dict[str, str] | None = None) -> Path | None:
    """Return the executable for ``name``, honouring ``FOLLVKIT_<NAME>_BIN`` overrides."""
    environment = dict(os.environ if env is None else env)
    override = (environment.get(_override_key(name)) or "").strip()
    if override:
        candidate = Path(override).expanduser()
        return candidate if _is_executable(candidate) else None
    try:
        found = shutil.which(name, path=environment.get("PATH"))
    except TypeError:  # test doubles that only accept the command name
        found = shutil.which(name)
    if found:
        return Path(found)
    suffixes = ("", ".exe", ".cmd", ".bat") if os.name == "nt" else ("",)
    for directory in _candidate_dirs(environment):
        for suffix in suffixes:
            candidate = directory / f"{name}{suffix}"
            if _is_executable(candidate):
                return candidate
    return None


def executable_present(name: str, env: dict[str, str] | None = None) -> bool:
    return find_cli(name, env) is not None
