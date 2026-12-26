"""Curated skill library: the manifest that controls which builtin skills are visible.

FollvKit ships only the curated core skills under ``skills/builtin/``. The
``skills/library.json`` manifest remains the single source of truth for active
counts and optional future disable entries (``disabled`` is empty in the default
distribution). Only enabled skills are exposed to the CLI, the web UI, the
context-budget estimate and the harness instructions.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
LIBRARY_RELATIVE = Path("skills") / "library.json"


class LibraryError(ValueError):
    """The manifest is malformed; callers may decide to fail open or closed."""


def manifest_path(root: Path | str | None = None) -> Path:
    return Path(root if root is not None else PROJECT_ROOT) / LIBRARY_RELATIVE


def _read_manifest(root: Path | str | None = None) -> dict:
    path = manifest_path(root)
    if not path.is_file():
        return {"version": 1, "disabled": {}, "added": {}}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise LibraryError(f"无法读取技能库清单 {path}: {error}") from error
    if not isinstance(payload, dict):
        raise LibraryError(f"技能库清单根节点必须是对象: {path}")
    disabled = payload.get("disabled", {})
    if not isinstance(disabled, dict):
        raise LibraryError(f"技能库清单 disabled 必须是对象: {path}")
    for name, item in disabled.items():
        if not isinstance(name, str) or not name:
            raise LibraryError(f"技能库清单包含非法技能名: {name!r}")
        if item is not None and not isinstance(item, dict):
            raise LibraryError(f"技能库清单条目必须是对象或 null: {name}")
    return payload


@lru_cache(maxsize=8)
def _cached_names(root_key: str, mtime_ns: int) -> frozenset[str]:
    payload = _read_manifest(Path(root_key))
    return frozenset(payload.get("disabled", {}))


def disabled_names(root: Path | str | None = None) -> frozenset[str]:
    """Return disabled skill directory names; an absent/invalid file fails open."""
    base = Path(root if root is not None else PROJECT_ROOT)
    path = manifest_path(base)
    try:
        mtime = path.stat().st_mtime_ns
    except OSError:
        return frozenset()
    try:
        return _cached_names(str(base.resolve()), mtime)
    except LibraryError:
        return frozenset()


def manifest(root: Path | str | None = None) -> dict:
    return _read_manifest(root)


def is_enabled(name: str, root: Path | str | None = None) -> bool:
    return name not in disabled_names(root)


def enabled_skill_dirs(root: Path | str | None = None) -> list[Path]:
    base = Path(root if root is not None else PROJECT_ROOT)
    builtin = base / "skills" / "builtin"
    if not builtin.is_dir():
        return []
    disabled = disabled_names(base)
    return [entry for entry in sorted(builtin.iterdir())
            if entry.is_dir() and entry.name not in disabled and (entry / "SKILL.md").is_file()]


def enabled_skill_names(root: Path | str | None = None) -> list[str]:
    return [entry.name for entry in enabled_skill_dirs(root)]


def validate(root: Path | str | None = None) -> list[str]:
    """Return human-readable problems; empty means the manifest is consistent."""
    base = Path(root if root is not None else PROJECT_ROOT)
    problems: list[str] = []
    try:
        payload = _read_manifest(base)
    except LibraryError as error:
        return [str(error)]
    disabled = payload.get("disabled", {})
    active = set(enabled_skill_names(base))
    if payload.get("active_count") != len(active):
        problems.append(f"active_count 记录为 {payload.get('active_count')}，实际 {len(active)}")
    if payload.get("disabled_count") != len(disabled):
        problems.append(f"disabled_count 记录为 {payload.get('disabled_count')}，实际 {len(disabled)}")
    for name, item in disabled.items():
        if not (base / "skills" / "builtin" / name / "SKILL.md").is_file():
            problems.append(f"停用项在磁盘上不存在: {name}")
            continue
        replacement = (item or {}).get("replacement") if isinstance(item, dict) else None
        if replacement and replacement not in active:
            problems.append(f"{name} 的替代技能未启用: {replacement}")
    for name in active:
        if name in disabled:
            problems.append(f"技能同时处于启用和停用: {name}")
    return problems
