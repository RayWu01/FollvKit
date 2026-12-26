"""爆款拆解 Skill 发现（RI-022）。

内置默认 Skill 位于 ``skills/builtin/skill-viral-breakdown``；RI-017 受管目录
（默认 ``~/.follvkit/skills``，可用 ``FOLLVKIT_SKILLS_DIR`` 覆盖）中带爆款拆解
标记的已启用 Skill 也会被发现。只读取 SKILL.md / FollvKit-META.md / 清单等文本，
不执行导入内容中的任何脚本。
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from follvkit import skill_library, skill_registry

DEFAULT_SKILL_NAME = "skill-viral-breakdown"
DEFAULT_DISPLAY_NAME = "爆款拆解"

# 明确的能力标记，避免把只在描述里提到「爆款拆解」的普通技能算进来。
MARKER_TOKENS = {
    "breakdown",
    "viral-breakdown",
    "viral_breakdown",
    "viralbreakdown",
    "breakdown-skill",
    "breakdown-studio",
    "爆款拆解",
    "爆款拆解skill",
}
MARKER_SUBSTRINGS = ("breakdown", "爆款拆解")
TAG_KEY_RE = re.compile(
    r"(?i)^\s*(?:[-*]\s*)?(?:\*\*)?(tags?|标签|能力标签|capabilities|capability|能力|category|分类)(?:\*\*)?\s*[:：]"
)
PLAIN_TAG_LINE_RE = re.compile(r"(?i)^\s*(?:[-*]\s*)?(?:\*\*)?(?:tags?|标签|能力标签)(?:\*\*)?\s*[:：](.+)$")
BACKTICK_RE = re.compile(r"`([^`]+)`")
FRONTMATTER_TAG_RE = re.compile(r"(?i)^\s*tags?\s*:\s*(.+)$")


def _split_tokens(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        rows: list[str] = []
        for item in value:
            rows.extend(_split_tokens(item))
        return rows
    if isinstance(value, dict):
        rows = []
        for item in value.values():
            rows.extend(_split_tokens(item))
        return rows
    text = str(value).strip().strip("\"'")
    if not text:
        return []
    text = text.strip("[](){}")
    parts = re.split(r"[,，、;；\s/|]+", text)
    return [part.strip().strip("\"'`#") for part in parts if part.strip().strip("\"'`#")]


def normalize_tags(value: Any) -> set[str]:
    return {token.lower() for token in _split_tokens(value) if token}


def tags_from_metadata_text(text: str) -> set[str]:
    """从 FollvKit-META.md / SKILL.md frontmatter 里读取 tags 类字段。"""
    tokens: set[str] = set()
    lines = (text or "").splitlines()
    in_frontmatter = bool(lines and lines[0].strip() == "---")
    index = 0
    while index < len(lines):
        line = lines[index]
        if in_frontmatter and index > 0 and line.strip() == "---":
            in_frontmatter = False
            index += 1
            continue
        match = TAG_KEY_RE.match(line)
        if match:
            key_indent = len(line) - len(line.lstrip(" "))
            value = line.split(":", 1)[1] if ":" in line else line.split("：", 1)[1]
            tokens.update(normalize_tags(value))
            if value.strip() in {"", "|", ">", "|-", ">-", "["}:
                cursor = index + 1
                while cursor < len(lines):
                    child = lines[cursor]
                    if not child.strip():
                        cursor += 1
                        continue
                    child_indent = len(child) - len(child.lstrip(" "))
                    stripped_child = child.strip()
                    if stripped_child.startswith("---"):
                        break
                    if in_frontmatter and child_indent <= key_indent and not stripped_child.startswith("-"):
                        break
                    if not stripped_child.startswith("-") and ":" in stripped_child:
                        break
                    tokens.update(normalize_tags(stripped_child.lstrip("-")))
                    cursor += 1
            index += 1
            continue
        # frontmatter 的块状 tags: 后面跟随 "- breakdown"
        if in_frontmatter and FRONTMATTER_TAG_RE.match(line):
            index += 1
            continue
        index += 1
    # 兼容 YAML 内联数组 / 单行 tags: breakdown, viral-breakdown
    for match in re.finditer(r"(?im)^\s*tags?\s*:\s*\[([^\]]+)\]", text or ""):
        tokens.update(normalize_tags(match.group(1)))
    return tokens


def _is_marker_token(token: str) -> bool:
    lowered = token.strip().lower()
    if not lowered:
        return False
    if lowered in MARKER_TOKENS:
        return True
    return any(part in lowered for part in MARKER_SUBSTRINGS)


def has_breakdown_marker(name: str, tags: set[str] | None = None) -> bool:
    if any(_is_marker_token(tag) for tag in (tags or set())):
        return True
    lowered = (name or "").strip().lower()
    return any(part in lowered for part in MARKER_SUBSTRINGS)


def _read_text(path: Path, limit: int = 256 * 1024) -> str:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return ""


def _parse_meta(path: Path) -> dict:
    parsed = skill_registry.parse_skill_md(path)
    return parsed if isinstance(parsed, dict) else {}


def _tags_for_directory(directory: Path) -> set[str]:
    tags: set[str] = set()
    meta_path = directory / "FollvKit-META.md"
    if meta_path.is_file():
        tags |= _tag_fields_text(_read_text(meta_path))
    skill_md = directory / "SKILL.md"
    if skill_md.is_file():
        tags |= tags_from_metadata_text(_read_text(skill_md))
    return tags


def _tag_fields_text(text: str) -> set[str]:
    """解析 FollvKit-META.md 中的 tags/能力标签行与表格。"""
    tokens = tags_from_metadata_text(text)
    for line in (text or "").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if not any(word in stripped.lower() for word in ("tag", "标签", "能力")):
            continue
        for quoted in BACKTICK_RE.findall(stripped):
            tokens.update(normalize_tags(quoted))
        if "|" in stripped:
            cells = [cell.strip() for cell in stripped.strip("|").split("|")]
            if len(cells) >= 2 and any(word in cells[0].lower() for word in ("tag", "标签", "能力")):
                tokens.update(normalize_tags(cells[1]))
    return tokens


def _entry_tags_from_record(record: dict, manifest_entry: dict | None) -> set[str]:
    tags: set[str] = set()
    for container in (record, manifest_entry or {}):
        if not isinstance(container, dict):
            continue
        for key in ("tags", "tag", "capabilities", "capability", "category", "categories"):
            if key in container:
                tags |= normalize_tags(container[key])
        extra = container.get("metadata")
        if isinstance(extra, dict):
            for key in ("tags", "tag", "capabilities", "category"):
                if key in extra:
                    tags |= normalize_tags(extra[key])
        if str(container.get("breakdown", "")).strip().lower() in {"true", "yes", "1"}:
            tags.add("breakdown")
        if str(container.get("viral_breakdown", "")).strip().lower() in {"true", "yes", "1"}:
            tags.add("viral-breakdown")
    return tags


def _skill_record(*, name: str, origin: str, enabled: bool, layer: str, description: str,
                  tags: set[str], version: Any = None, license_value: Any = None,
                  source: dict | None = None) -> dict:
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
        "layer": layer or "general",
        "tags": sorted(tags),
        "breakdown": True,
        "isDefault": is_default,
        "version": version,
        "license": license_value,
        "source": source or {"type": origin, "value": name},
        "requiresAgent": requires_agent,
        "supportedEngines": supported_engines,
    }


def _library_added(root: Path, name: str) -> dict:
    try:
        manifest = skill_library.manifest(root)
    except skill_library.LibraryError:
        return {}
    added = manifest.get("added") if isinstance(manifest.get("added"), dict) else {}
    entry = added.get(name)
    return entry if isinstance(entry, dict) else {}


def discover_breakdown_skills(root: Path | str | None = None, *,
                              include_disabled: bool = False) -> list[dict]:
    """发现内置与受管目录里带爆款拆解标记的 Skill（默认只返回已启用）。"""
    base = Path(root if root is not None else skill_registry.PROJECT_ROOT)
    rows: list[dict] = []

    added_manifest = {}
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
        tags = _tags_for_directory(directory)
        tags |= _entry_tags_from_record(record, added_entry)
        if name == DEFAULT_SKILL_NAME:
            tags |= {"breakdown", "viral-breakdown", "爆款拆解"}
        if not has_breakdown_marker(name, tags):
            continue
        rows.append(_skill_record(
            name=name,
            origin="builtin",
            enabled=bool(record.get("enabled")),
            layer=record.get("layer") or "general",
            description=record.get("description") or "",
            tags=tags,
            version=record.get("version") or added_entry.get("version"),
            license_value=record.get("license") or added_entry.get("license"),
            source=record.get("source") or {"type": "builtin", "value": f"skills/builtin/{name}"},
        ))

    try:
        managed_manifest = skill_registry.load_manifest()
    except Exception:  # noqa: BLE001 —— 清单损坏时列表仍要可用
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
        tags = _tags_for_directory(directory)
        tags |= _entry_tags_from_record(record, manifest_entry)
        if not has_breakdown_marker(name, tags):
            continue
        rows.append(_skill_record(
            name=name,
            origin=record.get("origin") or "imported",
            enabled=bool(record.get("enabled")),
            layer=record.get("layer") or "general",
            description=record.get("description") or "",
            tags=tags,
            version=record.get("version"),
            license_value=record.get("license"),
            source=record.get("source"),
        ))

    def sort_key(item: dict) -> tuple:
        return (
            0 if item.get("isDefault") else 1,
            0 if item.get("origin") == "builtin" else 1,
            str(item.get("name") or "").lower(),
        )

    rows.sort(key=sort_key)
    return rows


def find_breakdown_skill(name: str, root: Path | str | None = None, *,
                         include_disabled: bool = False) -> dict | None:
    wanted = (name or "").strip()
    if not wanted:
        return None
    for item in discover_breakdown_skills(root, include_disabled=include_disabled):
        if item.get("name") == wanted:
            return item
    return None


def skill_directory(record: dict, root: Path | str | None = None) -> Path | None:
    base = Path(root if root is not None else skill_registry.PROJECT_ROOT)
    name = str(record.get("name") or "")
    if not name:
        return None
    if record.get("origin") == "builtin":
        candidate = (base / "skills" / "builtin" / name).resolve()
        try:
            candidate.relative_to((base / "skills" / "builtin").resolve())
        except ValueError:
            return None
        return candidate if candidate.is_dir() else None
    managed = skill_registry.managed_root().resolve()
    candidate = (managed / name).resolve()
    try:
        candidate.relative_to(managed)
    except ValueError:
        return None
    return candidate if candidate.is_dir() else None


def load_skill_instructions(record: dict, root: Path | str | None = None,
                            limit: int = 16_000) -> str:
    directory = skill_directory(record, root)
    if directory is None:
        return ""
    skill_md = directory / "SKILL.md"
    if not skill_md.is_file():
        return ""
    parsed = _parse_meta(skill_md)
    body = str(parsed.get("body") or "").strip()
    if not body:
        body = _read_text(skill_md)
    return body[:limit]


def list_breakdown_skills_payload(root: Path | str | None = None) -> dict:
    items = discover_breakdown_skills(root)
    default_id = next((item["name"] for item in items if item.get("isDefault")), "")
    root_label = str(Path(root if root is not None else skill_registry.PROJECT_ROOT))
    return {
        "items": items,
        "skills": items,
        "total": len(items),
        "defaultId": default_id,
        "root": root_label,
        "managedRoot": str(skill_registry.managed_root()),
    }
