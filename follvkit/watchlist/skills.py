"""对标/竞品分析 Skill 发现（RI-026，复用 RI-022 发现模式）。

同时扫描：
1. 内置技能目录 ``skills/builtin/``（默认包含 ``skill-competitor-analysis``）；
2. RI-017 受管技能目录（默认 ``~/.follvkit/skills``，可用 ``FOLLVKIT_SKILLS_DIR`` 覆盖）。

只返回**已启用且非 orphan**、且带对标/竞品分析标记的 Skill；
仅读取 SKILL.md / FollvKit-META.md / 清单文本，绝不执行任何导入脚本。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from follvkit import skill_library, skill_registry
from follvkit.breakdown_studio import skills as bd_skills

DEFAULT_SKILL_NAME = "skill-competitor-analysis"
DEFAULT_DISPLAY_NAME = "竞品分析"

# 明确的对标/竞品分析能力标记，避免把无关技能误收到对标账号弹窗。
MARKER_TOKENS = {
    "competitor",
    "competitor-analysis",
    "competitor_analysis",
    "watchlist",
    "benchmark",
    "benchmark-account",
    "benchmark_account",
    "benchmark-analysis",
    "account-benchmark",
    "competitor-skill",
    "对标",
    "对标账号",
    "对标分析",
    "竞品",
    "竞品分析",
    "竞品账号",
}
MARKER_SUBSTRINGS = ("competitor", "watchlist", "benchmark", "对标", "竞品")


def _is_marker_token(token: str) -> bool:
    lowered = (token or "").strip().lower()
    if not lowered:
        return False
    if lowered in MARKER_TOKENS:
        return True
    return any(part in lowered for part in MARKER_SUBSTRINGS)


def has_watchlist_marker(name: str, tags: set[str] | None = None) -> bool:
    if any(_is_marker_token(tag) for tag in (tags or set())):
        return True
    lowered = (name or "").strip().lower()
    return any(part in lowered for part in MARKER_SUBSTRINGS)


def _skill_record(
    *,
    name: str,
    origin: str,
    enabled: bool,
    layer: str,
    description: str,
    tags: set[str],
    version: Any = None,
    license_value: Any = None,
    source: dict | None = None,
) -> dict:
    is_default = name == DEFAULT_SKILL_NAME
    display_name = DEFAULT_DISPLAY_NAME if is_default else name
    requires_agent = not is_default
    supported_engines = ["local", "agent"] if is_default else ["agent"]
    return {
        "name": name,
        "displayName": display_name,
        "description": (description or "").strip(),
        "origin": origin,
        "enabled": bool(enabled),
        "layer": layer or "discover",
        "tags": sorted(tags),
        "watchlist": True,
        "isDefault": is_default,
        "version": version,
        "license": license_value,
        "source": source or {"type": origin, "value": name},
        "requiresAgent": requires_agent,
        "supportedEngines": supported_engines,
    }


def _entry_tags(record: dict, manifest_entry: dict | None) -> set[str]:
    tags = bd_skills._entry_tags_from_record(record, manifest_entry)
    for container in (record, manifest_entry or {}):
        if not isinstance(container, dict):
            continue
        for flag in ("competitor", "watchlist", "benchmark"):
            if str(container.get(flag, "")).strip().lower() in {"true", "yes", "1"}:
                tags.add(flag)
    return tags


def discover_watchlist_skills(
    root: Path | str | None = None,
    *,
    include_disabled: bool = False,
) -> list[dict]:
    """发现内置与受管目录中可用于对标/竞品分析的 Skill（默认只返回已启用）。"""
    base = Path(root if root is not None else skill_registry.PROJECT_ROOT)
    rows: list[dict] = []

    added_manifest: dict = {}
    try:
        raw_manifest = skill_library.manifest(base)
        if isinstance(raw_manifest.get("added"), dict):
            added_manifest = raw_manifest["added"]
    except skill_library.LibraryError:
        added_manifest = {}

    for record in skill_registry.list_builtin(base):
        if not include_disabled and not record.get("enabled"):
            continue
        name = record.get("name") or ""
        directory = base / "skills" / "builtin" / name
        added_entry = added_manifest.get(name) if isinstance(added_manifest.get(name), dict) else {}
        tags = bd_skills._tags_for_directory(directory)
        tags |= _entry_tags(record, added_entry)
        if name == DEFAULT_SKILL_NAME:
            tags |= {"competitor", "competitor-analysis", "watchlist", "benchmark", "竞品分析", "对标分析"}
        if not has_watchlist_marker(name, tags):
            continue
        rows.append(
            _skill_record(
                name=name,
                origin="builtin",
                enabled=bool(record.get("enabled")),
                layer=record.get("layer") or "discover",
                description=record.get("description") or "",
                tags=tags,
                version=record.get("version") or added_entry.get("version"),
                license_value=record.get("license") or added_entry.get("license"),
                source=record.get("source") or {"type": "builtin", "value": f"skills/builtin/{name}"},
            )
        )

    try:
        managed_manifest = skill_registry.load_manifest()
    except Exception:  # noqa: BLE001 —— 清单损坏时内置默认技能仍应可用
        managed_manifest = {"installed": {}}
    installed = managed_manifest.get("installed") if isinstance(managed_manifest, dict) else {}
    if not isinstance(installed, dict):
        installed = {}
    managed_root = skill_registry.managed_root()
    for record in skill_registry.list_installed(base):
        if record.get("orphan"):
            continue
        if not include_disabled and not record.get("enabled"):
            continue
        name = record.get("name") or ""
        directory = managed_root / name
        manifest_entry = installed.get(name) if isinstance(installed.get(name), dict) else {}
        tags = bd_skills._tags_for_directory(directory)
        tags |= _entry_tags(record, manifest_entry)
        if not has_watchlist_marker(name, tags):
            continue
        rows.append(
            _skill_record(
                name=name,
                origin=record.get("origin") or "imported",
                enabled=bool(record.get("enabled")),
                layer=record.get("layer") or "discover",
                description=record.get("description") or "",
                tags=tags,
                version=record.get("version"),
                license_value=record.get("license"),
                source=record.get("source"),
            )
        )

    def sort_key(item: dict) -> tuple:
        return (
            0 if item.get("isDefault") else 1,
            0 if item.get("origin") == "builtin" else 1,
            str(item.get("name") or "").lower(),
        )

    rows.sort(key=sort_key)
    return rows


def find_watchlist_skill(
    name: str,
    root: Path | str | None = None,
    *,
    include_disabled: bool = False,
) -> dict | None:
    wanted = (name or "").strip()
    if not wanted:
        return None
    for item in discover_watchlist_skills(root, include_disabled=include_disabled):
        if item.get("name") == wanted:
            return item
    return None


def load_skill_instructions(
    record: dict,
    root: Path | str | None = None,
    limit: int = 16_000,
) -> str:
    return bd_skills.load_skill_instructions(record, root, limit=limit)


def list_watchlist_skills_payload(root: Path | str | None = None) -> dict:
    items = discover_watchlist_skills(root)
    default_id = next((item["name"] for item in items if item.get("isDefault")), "")
    return {
        "items": items,
        "skills": items,
        "total": len(items),
        "defaultId": default_id,
        "root": "skills/builtin + ~/.follvkit/skills",
        "managedRoot": str(skill_registry.managed_root()),
    }
