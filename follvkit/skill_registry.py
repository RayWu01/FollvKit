"""RI-017 一期：可插拔用户技能受管目录、导入分析与管理。

设计边界（只做本地文件操作与显式确认后的只读下载）：
- 用户导入/生成的技能落在仓库外受管目录（默认 ``~/.follvkit/skills/<name>/``），
  清单 ``installed.json`` 也在该目录下；备份落在 ``~/.follvkit/skills-backup``。
- 分析阶段只做文本读取、复制/安全解压与静态扫描，**绝不执行**被分析内容里的
  脚本、命令或依赖安装。
- 在线拉取必须显式 ``confirm_fetch=True`` 才会发起网络请求；网络失败只做降级。
- 内置技能与 ``skills/library.json`` 只读，不修改既有语义。
"""
from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import sys
import tarfile
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:  # requests 是项目既有依赖；缺失时在线路径静默降级
    import requests
except Exception:  # pragma: no cover - 环境缺依赖时保持模块可导入
    requests = None  # type: ignore[assignment]

from follvkit import skill_library

PROJECT_ROOT = Path(__file__).resolve().parents[1]

LAYER_ORDER = ("discover", "plan", "produce", "publish", "attribute", "general")
LAYER_META: dict[str, tuple[str, str]] = {
    "discover": ("发现", "找热点/趋势/对标与爆款拆解"),
    "plan": ("策划", "选题/栏目/日历"),
    "produce": ("制作", "图文视频音频等加工"),
    "publish": ("发布", "多平台发布与排队"),
    "attribute": ("归因", "数据/复盘"),
    "general": ("通用", "跨环节辅助"),
}
LAYER_SCENES: dict[str, list[str]] = {
    "discover": ["发现热点与趋势线索", "对标账号、爆款拆解与选题库线索整理"],
    "plan": ["确定选题方向与栏目", "排布内容日历"],
    "produce": ["图文/视频/音频等内容加工", "素材处理与成片输出"],
    "publish": ["多平台发布与排队", "发布前检查与状态记录"],
    "attribute": ["效果数据回收", "复盘与经验沉淀"],
    "general": ["跨环节辅助任务", "通用素材与流程支持"],
}
ORIGINS = ("builtin", "imported", "generated")

NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
ANALYSIS_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

MAX_FILES = 5000
MAX_BYTES = 200 * 1024 * 1024
MAX_SKILL_MD_BYTES = 256 * 1024
MAX_SCAN_FILE_BYTES = 1024 * 1024
MAX_FINDINGS = 300
STAGING_TTL_SECONDS = 24 * 3600
FETCH_TIMEOUT = (5, 30)
MAX_ONLINE_CANDIDATES = 5
CANDIDATE_LIMIT = 20
HIGH_OVERLAP = 0.5
SAME_LAYER_OVERLAP = 0.2
NAME_SIMILARITY = 0.72

NETWORK_NOTE = "在线搜索不可用，已展示本地候选"
LICENSE_FILE_RE = re.compile(r"^(LICENSE|LICENCE|COPYING)(\.[A-Za-z0-9]+)?$", re.I)
CODE_SUFFIXES = {
    ".py", ".sh", ".bash", ".zsh", ".js", ".mjs", ".cjs", ".ts", ".tsx",
    ".ps1", ".bat", ".cmd", ".rb", ".pl", ".php",
}
TEXT_SUFFIXES = {
    ".md", ".markdown", ".txt", ".yaml", ".yml", ".json", ".toml", ".ini",
    ".cfg", ".conf", ".html", ".htm", ".css", ".xml", ".csv", ".sql",
} | CODE_SUFFIXES
SKIP_TREE_DIRS = {".git", "__pycache__", ".staging"}
DEP_FILENAMES = {
    "requirements.txt", "pyproject.toml", "package.json", "pipfile",
    "environment.yml", "environment.yaml", "setup.py", "setup.cfg",
    "gemfile", "composer.json",
}


class SkillRegistryError(ValueError):
    """可被 Web 层转成 4xx 的结构化错误。"""

    def __init__(self, message: str, *, code: str = "error", status_code: int = 400, **extra: Any):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code
        self.extra = extra

    def as_detail(self) -> dict[str, Any]:
        detail: dict[str, Any] = {"message": self.message, "code": self.code}
        detail.update(self.extra)
        return detail


# ---------------------------------------------------------------------------
# 路径、清单与暂存
# ---------------------------------------------------------------------------

def managed_root() -> Path:
    """受管技能根目录；每次调用实时读取环境变量（便于测试覆盖）。"""
    override = (os.environ.get("FOLLVKIT_SKILLS_DIR") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".follvkit" / "skills"


def backup_root() -> Path:
    override = (os.environ.get("FOLLVKIT_SKILLS_BACKUP_DIR") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".follvkit" / "skills-backup"


def manifest_path() -> Path:
    return managed_root() / "installed.json"


def staging_root() -> Path:
    return managed_root() / ".staging"


def _empty_manifest() -> dict[str, Any]:
    return {"version": 1, "installed": {}}


def read_manifest_safe() -> tuple[dict[str, Any], str | None]:
    """读取 installed.json；缺失/损坏时 fail-safe 返回空清单和可读错误。"""
    path = manifest_path()
    if not path.exists():
        return _empty_manifest(), None
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as error:
        return _empty_manifest(), f"无法读取安装清单 installed.json：{error}"
    try:
        payload = json.loads(text)
    except ValueError as error:
        return _empty_manifest(), f"安装清单 installed.json 已损坏：{error}"
    if not isinstance(payload, dict):
        return _empty_manifest(), "安装清单 installed.json 根节点必须是对象"
    installed = payload.get("installed", {})
    if not isinstance(installed, dict):
        return _empty_manifest(), "安装清单 installed.json 的 installed 字段必须是对象"
    clean: dict[str, Any] = {}
    for name, entry in installed.items():
        if isinstance(name, str) and name and isinstance(entry, dict):
            clean[name] = entry
    return {"version": 1, "installed": clean}, None


def load_manifest() -> dict[str, Any]:
    return read_manifest_safe()[0]


def manifest_error() -> str | None:
    return read_manifest_safe()[1]


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _write_manifest(payload: dict[str, Any]) -> None:
    _atomic_write_json(
        manifest_path(),
        {"version": 1, "installed": payload.get("installed", {})},
    )


def _new_staging() -> tuple[str, Path]:
    root = staging_root()
    root.mkdir(parents=True, exist_ok=True)
    for _ in range(8):
        analysis_id = secrets.token_hex(8)
        directory = root / analysis_id
        try:
            directory.mkdir()
            return analysis_id, directory
        except FileExistsError:
            continue
    raise SkillRegistryError("无法创建暂存目录", code="staging_failed", status_code=500)


def _staging_dir(analysis_id: str) -> Path | None:
    if not isinstance(analysis_id, str) or not ANALYSIS_ID_RE.match(analysis_id):
        return None
    root = staging_root()
    candidate = (root / analysis_id).resolve()
    try:
        root_res = root.resolve()
    except OSError:
        return None
    if candidate.parent != root_res:
        return None
    return candidate


def _remove_staging_dir(directory: Path) -> None:
    """删除暂存分析目录，并在 .staging 为空时一并清理空目录。"""
    shutil.rmtree(directory, ignore_errors=True)
    parent = directory.parent
    try:
        if parent.name == ".staging" and parent.is_dir() and not any(parent.iterdir()):
            parent.rmdir()
    except OSError:
        pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# SKILL.md 解析
# ---------------------------------------------------------------------------

def _empty_parsed(path: Path, raw: str = "") -> dict[str, Any]:
    return {
        "name": path.parent.name,
        "frontmatter_name": "",
        "description": "",
        "layer": "general",
        "version": None,
        "license": None,
        "draft": False,
        "origin": None,
        "metadata": {},
        "body": raw.strip(),
        "raw": raw,
    }


def parse_skill_md(path: Path) -> dict[str, Any]:
    """解析 SKILL.md 的 frontmatter 与正文；只做文本读取，不执行任何内容。"""
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            raw = handle.read(MAX_SKILL_MD_BYTES)
    except OSError:
        return _parse_skill_md_text("", path.parent.name)
    return _parse_skill_md_text(raw, path.parent.name)


def _parse_skill_md_text(raw: str, fallback_name: str) -> dict[str, Any]:
    parsed = _empty_parsed(Path(fallback_name) / "SKILL.md", raw)
    lines = raw.splitlines()
    if not lines or lines[0].strip() != "---":
        return parsed
    end = None
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            end = index
            break
    if end is None:
        return parsed
    body = "\n".join(lines[end + 1:]).strip()
    parsed["body"] = body
    fm = lines[1:end]
    name = ""
    description = ""
    layer = ""
    version: str | None = None
    license_value: str | None = None
    origin_value: str | None = None
    draft = False
    metadata: dict[str, Any] = {}
    index = 0
    while index < len(fm):
        line = fm[index]
        if not line.strip() or line.lstrip().startswith("#"):
            index += 1
            continue
        if line[0].isspace():
            index += 1
            continue
        match = re.match(r"^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$", line)
        if not match:
            index += 1
            continue
        key = match.group(1)
        value = (match.group(2) or "").strip()
        if key == "metadata" and (value == "" or value[:1] in {"|", ">"}):
            block: list[str] = []
            cursor = index + 1
            while cursor < len(fm):
                child = fm[cursor]
                if child.strip() == "" or child[0].isspace():
                    block.append(child)
                    cursor += 1
                else:
                    break
            stack: list[tuple[int, str]] = []
            for child in block:
                if not child.strip() or child.lstrip().startswith("#"):
                    continue
                indent = len(child) - len(child.lstrip())
                stripped = child.strip()
                inner = re.match(r"^([A-Za-z][A-Za-z0-9_.-]*):(?:\s*(.*))?$", stripped)
                if not inner:
                    continue
                inner_key = inner.group(1)
                inner_value = (inner.group(2) or "").strip().strip('"').strip("'")
                while stack and stack[-1][0] >= indent:
                    stack.pop()
                path_keys = [entry[1] for entry in stack] + [inner_key]
                metadata[".".join(path_keys)] = inner_value
                if inner_key in {"version", "license", "origin", "draft"} and inner_key not in metadata:
                    metadata[inner_key] = inner_value
                stack.append((indent, inner_key))
            index = cursor
        elif key == "description":
            if value[:1] in {"|", ">"}:
                block = []
                cursor = index + 1
                while cursor < len(fm):
                    child = fm[cursor]
                    if child.strip() == "":
                        block.append("")
                        cursor += 1
                        continue
                    indent = len(child) - len(child.lstrip())
                    if indent == 0:
                        break
                    block.append(child.strip())
                    cursor += 1
                description = " ".join(part for part in block if part).strip()
                index = cursor
            else:
                description = value.strip('"').strip("'")
                index += 1
        else:
            if key == "name":
                name = value.strip('"').strip("'")
            elif key == "layer":
                layer = value.strip('"').strip("'")
            elif key == "version":
                version = value.strip('"').strip("'") or None
            elif key == "license":
                license_value = value.strip('"').strip("'") or None
            elif key == "origin":
                origin_value = value.strip('"').strip("'") or None
            elif key == "draft":
                draft = value.strip('"').strip("'").lower() in {"true", "yes", "1"}
            index += 1
    had_name = any(
        line and not line[0].isspace() and re.match(r"^name\s*:", line)
        for line in fm
    )
    if not name:
        name = fallback_name
    if layer not in LAYER_ORDER:
        layer = "general"
    version = version or (metadata.get("version") or None)
    license_value = license_value or (metadata.get("license") or None)
    origin_value = origin_value or (metadata.get("origin") or None)
    if str(metadata.get("draft", "")).strip().lower() in {"true", "yes", "1"}:
        draft = True
    parsed.update({
        "name": name,
        "frontmatter_name": name if had_name else "",
        "description": description,
        "layer": layer,
        "version": version,
        "license": license_value,
        "draft": draft,
        "origin": origin_value,
        "metadata": metadata,
    })
    return parsed


def find_license_files(directory: Path) -> list[str]:
    results: list[str] = []
    try:
        entries = sorted(directory.iterdir(), key=lambda item: item.name.lower())
    except OSError:
        return results
    for entry in entries:
        if entry.is_symlink() or not entry.is_file():
            continue
        if LICENSE_FILE_RE.match(entry.name):
            results.append(entry.name)
    return results


def _infer_license_name(directory: Path, files: list[str]) -> str | None:
    for filename in files:
        try:
            with (directory / filename).open("r", encoding="utf-8", errors="ignore") as handle:
                text = handle.read(4096).lower()
        except OSError:
            continue
        if "mit license" in text or "permission is hereby granted, free of charge" in text:
            return "MIT"
        if "apache license" in text:
            return "Apache-2.0"
        if "gnu general public license" in text:
            return "GPL"
        if "redistribution and use in source and binary forms" in text:
            return "BSD"
    return files[0] if files else None


def _detect_license(directory: Path, metadata_license: str | None = None) -> str | None:
    if metadata_license:
        return metadata_license
    files = find_license_files(directory)
    return _infer_license_name(directory, files)


def extract_how_to_use_text(parsed: dict[str, Any]) -> str:
    body = (parsed.get("body") or "").strip()
    description = (parsed.get("description") or "").strip()
    section = _extract_body_section(body, ("使用时机", "何时使用", "什么时候用", "触发条件", "适用场景", "when to use"))
    parts: list[str] = []
    if description:
        parts.append(description)
    if section:
        parts.append(section)
    else:
        lines = [
            line.strip() for line in body.splitlines()
            if line.strip() and not line.strip().startswith("#")
        ]
        if lines:
            parts.append(" ".join(lines[:6]))
    text = "\n".join(part for part in parts if part).strip()
    if len(text) > 800:
        text = text[:800].rstrip() + "…"
    return text


def _extract_body_section(body: str, headings: tuple[str, ...]) -> str:
    lines = body.splitlines()
    for index, line in enumerate(lines):
        stripped = line.strip()
        if not stripped:
            continue
        heading = stripped.lstrip("#").strip().strip("*").strip()
        matched = any(token.lower() in heading.lower() for token in headings)
        if not matched:
            continue
        collected: list[str] = []
        for child in lines[index + 1:]:
            child_stripped = child.strip()
            if child_stripped.startswith("#"):
                break
            if child_stripped and len(child_stripped) <= 24 and child_stripped.endswith(("：", ":")):
                break
            if child_stripped:
                collected.append(child_stripped)
            if len(" ".join(collected)) >= 500:
                break
        section = " ".join(collected).strip()
        if section:
            return section[:500]
    return ""


# ---------------------------------------------------------------------------
# 树哈希、统计、安全复制/解压
# ---------------------------------------------------------------------------

def _iter_tree_files(directory: Path) -> list[tuple[str, Path]]:
    entries: list[tuple[str, Path]] = []
    if not directory.is_dir():
        return entries
    for root, dirs, files in os.walk(directory, followlinks=False):
        root_path = Path(root)
        dirs[:] = sorted(
            name for name in dirs
            if name not in SKIP_TREE_DIRS and not (root_path / name).is_symlink()
        )
        for name in sorted(files):
            path = root_path / name
            if path.is_symlink() or not path.is_file():
                continue
            rel = path.relative_to(directory).as_posix()
            entries.append((rel, path))
    entries.sort(key=lambda item: item[0])
    return entries


def tree_sha256(directory: Path) -> str:
    """稳定排序的相对路径 + 文件字节做 sha256；忽略 .git/__pycache__。"""
    digest = hashlib.sha256()
    for rel, path in _iter_tree_files(directory):
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        try:
            data = path.read_bytes()
        except OSError:
            data = b""
        digest.update(data)
        digest.update(b"\0")
    return digest.hexdigest()


def _tree_stats(directory: Path) -> tuple[int, int]:
    files = 0
    total = 0
    for _, path in _iter_tree_files(directory):
        files += 1
        try:
            total += path.stat().st_size
        except OSError:
            pass
    return files, total


def _safe_copy_tree(source: Path, destination: Path) -> None:
    source = source.resolve()
    if not source.is_dir():
        raise SkillRegistryError(f"来源目录不存在：{source.name}", code="invalid_source")
    destination.mkdir(parents=True, exist_ok=True)
    count = 0
    total = 0
    for root, dirs, files in os.walk(source, followlinks=False):
        root_path = Path(root)
        rel_root = root_path.relative_to(source)
        target_root = destination / rel_root
        target_root.mkdir(parents=True, exist_ok=True)
        dirs[:] = sorted(
            name for name in dirs
            if name not in SKIP_TREE_DIRS and not (root_path / name).is_symlink()
        )
        for name in sorted(files):
            path = root_path / name
            if path.is_symlink() or not path.is_file():
                continue
            count += 1
            if count > MAX_FILES:
                raise SkillRegistryError(f"来源文件数超过上限 {MAX_FILES}", code="too_many_files")
            try:
                size = path.stat().st_size
            except OSError:
                size = 0
            total += size
            if total > MAX_BYTES:
                raise SkillRegistryError("来源大小超过 200MB 上限", code="too_large")
            target = target_root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)


def _checked_relative_parts(raw_name: str) -> list[str]:
    normalized = raw_name.replace("\\", "/")
    if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized):
        raise SkillRegistryError(f"压缩包包含绝对路径，已拒绝：{raw_name}", code="archive_traversal")
    parts = [part for part in normalized.split("/") if part not in {"", "."}]
    if any(part == ".." for part in parts):
        raise SkillRegistryError(f"压缩包包含路径穿越（..），已拒绝：{raw_name}", code="archive_traversal")
    if len(parts) > 64:
        raise SkillRegistryError("压缩包目录层级过深，已拒绝", code="archive_traversal")
    return parts


def _extract_zip(archive_path: Path, destination: Path) -> None:
    try:
        with zipfile.ZipFile(archive_path) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_FILES:
                raise SkillRegistryError(f"压缩包文件数超过上限 {MAX_FILES}", code="too_many_files")
            total = 0
            dest_res = destination.resolve()
            for info in infos:
                parts = _checked_relative_parts(info.filename)
                mode = (info.external_attr >> 16) & 0o170000
                if mode == stat.S_IFLNK:
                    raise SkillRegistryError(f"压缩包包含符号链接，已拒绝：{info.filename}", code="archive_symlink")
                if info.is_dir() or not parts:
                    continue
                if info.file_size > MAX_BYTES:
                    raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                total += info.file_size
                if total > MAX_BYTES:
                    raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                target = destination.joinpath(*parts)
                resolved = target.resolve()
                if dest_res not in resolved.parents or resolved == dest_res:
                    raise SkillRegistryError(f"压缩包路径越界，已拒绝：{info.filename}", code="archive_traversal")
                target.parent.mkdir(parents=True, exist_ok=True)
                written = 0
                with archive.open(info) as source, target.open("wb") as output:
                    while True:
                        chunk = source.read(65536)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > MAX_BYTES:
                            raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                        output.write(chunk)
    except zipfile.BadZipFile as error:
        raise SkillRegistryError(f"压缩包格式无效：{error}", code="invalid_archive") from error


def _extract_tar(archive_path: Path, destination: Path) -> None:
    try:
        with tarfile.open(archive_path, "r:*") as archive:
            members = archive.getmembers()
            if len(members) > MAX_FILES:
                raise SkillRegistryError(f"压缩包文件数超过上限 {MAX_FILES}", code="too_many_files")
            total = 0
            count = 0
            dest_res = destination.resolve()
            for member in members:
                if member.issym() or member.islnk():
                    raise SkillRegistryError(f"压缩包包含符号链接/硬链接，已拒绝：{member.name}", code="archive_symlink")
                if not (member.isfile() or member.isdir()):
                    raise SkillRegistryError(f"压缩包包含不支持的特殊文件：{member.name}", code="invalid_archive")
                parts = _checked_relative_parts(member.name)
                if member.isdir() or not parts:
                    continue
                count += 1
                if count > MAX_FILES:
                    raise SkillRegistryError(f"压缩包文件数超过上限 {MAX_FILES}", code="too_many_files")
                if member.size > MAX_BYTES:
                    raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                total += member.size
                if total > MAX_BYTES:
                    raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                target = destination.joinpath(*parts)
                resolved = target.resolve()
                if dest_res not in resolved.parents or resolved == dest_res:
                    raise SkillRegistryError(f"压缩包路径越界，已拒绝：{member.name}", code="archive_traversal")
                target.parent.mkdir(parents=True, exist_ok=True)
                source = archive.extractfile(member)
                if source is None:
                    continue
                written = 0
                with source, target.open("wb") as output:
                    while True:
                        chunk = source.read(65536)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > MAX_BYTES:
                            raise SkillRegistryError("压缩包解压大小超过 200MB 上限", code="too_large")
                        output.write(chunk)
    except tarfile.TarError as error:
        raise SkillRegistryError(f"压缩包格式无效：{error}", code="invalid_archive") from error


def _extract_archive(archive_path: Path, destination: Path) -> None:
    if zipfile.is_zipfile(archive_path):
        _extract_zip(archive_path, destination)
        return
    try:
        if tarfile.is_tarfile(archive_path):
            _extract_tar(archive_path, destination)
            return
    except OSError as error:
        raise SkillRegistryError(f"无法读取压缩包：{error}", code="invalid_archive") from error
    raise SkillRegistryError("来源不是有效的 zip/tar 压缩包，无法解压", code="invalid_archive")


def _locate_skill_root(extracted: Path) -> tuple[Path, list[str]]:
    notes: list[str] = []
    if (extracted / "SKILL.md").is_file() and not (extracted / "SKILL.md").is_symlink():
        return extracted, notes
    candidates: list[Path] = []
    for root, dirs, files in os.walk(extracted, followlinks=False):
        root_path = Path(root)
        dirs[:] = sorted(
            name for name in dirs
            if name not in SKIP_TREE_DIRS and not (root_path / name).is_symlink()
        )
        if "SKILL.md" in files:
            skill_md = root_path / "SKILL.md"
            if skill_md.is_file() and not skill_md.is_symlink():
                candidates.append(root_path)
    if not candidates:
        raise SkillRegistryError("未在来源中找到 SKILL.md，无法识别为技能目录", code="missing_skill_md")
    candidates.sort(key=lambda item: (len(item.relative_to(extracted).parts), str(item.relative_to(extracted))))
    chosen = candidates[0]
    if len(candidates) > 1:
        rel = chosen.relative_to(extracted).as_posix() or "."
        notes.append(f"发现 {len(candidates)} 个包含 SKILL.md 的目录，已选择最浅的 {rel}")
    return chosen, notes


# ---------------------------------------------------------------------------
# 内置 / 受管技能发现与总览
# ---------------------------------------------------------------------------

def _normalize_source(source: Any) -> dict[str, Any]:
    if not isinstance(source, dict):
        source = {}
    return {
        "type": source.get("type") or "path",
        "value": source.get("value") if isinstance(source.get("value"), str) else str(source.get("value") or ""),
        "commit": source.get("commit") if isinstance(source.get("commit"), str) else None,
        "ref": source.get("ref") if isinstance(source.get("ref"), str) else None,
    }


def list_builtin(root: Path | str | None = None) -> list[dict[str, Any]]:
    """扫描内置技能（含停用项），只读 skills/library.json 与 SKILL.md。"""
    base = Path(root if root is not None else PROJECT_ROOT)
    builtin_dir = base / "skills" / "builtin"
    if not builtin_dir.is_dir():
        return []
    disabled = set(skill_library.disabled_names(base))
    try:
        library = skill_library.manifest(base)
    except skill_library.LibraryError:
        library = {"disabled": {}, "added": {}}
    added = library.get("added") if isinstance(library.get("added"), dict) else {}
    records: list[dict[str, Any]] = []
    for directory in sorted(builtin_dir.iterdir(), key=lambda item: item.name):
        if directory.is_symlink() or not directory.is_dir():
            continue
        skill_md = directory / "SKILL.md"
        if not skill_md.is_file() or skill_md.is_symlink():
            continue
        parsed = parse_skill_md(skill_md)
        added_entry = added.get(directory.name) if isinstance(added.get(directory.name), dict) else {}
        license_value = added_entry.get("license") or _detect_license(directory, parsed.get("license"))
        version = parsed.get("version") or added_entry.get("version") or None
        records.append({
            "name": directory.name,
            "description": parsed.get("description", ""),
            "layer": parsed.get("layer", "general"),
            "enabled": directory.name not in disabled,
            "origin": "builtin",
            "source": {"type": "builtin", "value": f"skills/builtin/{directory.name}"},
            "version": version,
            "license": license_value,
            "draft": False,
            "executable": True,
        })
    return records


def list_installed(root: Path | str | None = None) -> list[dict[str, Any]]:
    """列出受管根下实际存在的技能（含 orphan 标记，不自动修改清单）。"""
    del root  # 保留签名兼容；受管根由环境变量/家目录解析
    base = managed_root()
    if not base.is_dir():
        return []
    manifest, _error = read_manifest_safe()
    installed = manifest.get("installed", {})
    records: list[dict[str, Any]] = []
    try:
        entries = sorted(base.iterdir(), key=lambda item: item.name)
    except OSError:
        return []
    for directory in entries:
        if directory.name.startswith(".") or directory.is_symlink() or not directory.is_dir():
            continue
        skill_md = directory / "SKILL.md"
        if not skill_md.is_file() or skill_md.is_symlink():
            continue
        parsed = parse_skill_md(skill_md)
        entry = installed.get(directory.name)
        if isinstance(entry, dict):
            layer = entry.get("layer") if entry.get("layer") in LAYER_ORDER else parsed.get("layer", "general")
            origin = entry.get("origin") if entry.get("origin") in {"imported", "generated"} else "imported"
            records.append({
                "name": directory.name,
                "description": entry.get("description") or parsed.get("description", ""),
                "layer": layer,
                "enabled": bool(entry.get("enabled", True)),
                "origin": origin,
                "draft": bool(entry.get("draft", False)),
                "source": _normalize_source(entry.get("source")),
                "version": entry.get("version"),
                "license": entry.get("license"),
                "installedAt": entry.get("installedAt"),
                "sha256": entry.get("sha256") or tree_sha256(directory),
                "executable": False,
                "orphan": False,
            })
        else:
            files = find_license_files(directory)
            records.append({
                "name": directory.name,
                "description": parsed.get("description", ""),
                "layer": parsed.get("layer", "general"),
                "enabled": False,
                "origin": "imported",
                "draft": False,
                "source": {"type": "path", "value": "清单缺失（orphan）", "commit": None, "ref": None},
                "version": parsed.get("version"),
                "license": _infer_license_name(directory, files),
                "installedAt": None,
                "sha256": tree_sha256(directory),
                "executable": False,
                "orphan": True,
            })
    return records


def all_skills(root: Path | str | None = None) -> list[dict[str, Any]]:
    return list_builtin(root) + list_installed(root)


def _origin_totals(skills: list[dict[str, Any]]) -> dict[str, int]:
    total = len(skills)
    enabled = sum(1 for skill in skills if skill.get("enabled"))
    return {"total": total, "enabled": enabled, "disabled": total - enabled}


def overview(root: Path | str | None = None) -> dict[str, Any]:
    skills = all_skills(root)
    origins: dict[str, dict[str, int]] = {}
    for origin in ORIGINS:
        origins[origin] = _origin_totals([skill for skill in skills if skill.get("origin") == origin])
    layers: list[dict[str, Any]] = []
    for key in LAYER_ORDER:
        label, role = LAYER_META[key]
        layer_skills = [skill for skill in skills if skill.get("layer", "general") == key]
        layers.append({
            "key": key,
            "label": label,
            "role": role,
            "total": len(layer_skills),
            "enabled": sum(1 for skill in layer_skills if skill.get("enabled")),
            "skills": [
                {
                    "name": skill["name"],
                    "layer": skill["layer"],
                    "origin": skill["origin"],
                    "enabled": bool(skill.get("enabled")),
                    "draft": bool(skill.get("draft")),
                    "description": skill.get("description", ""),
                }
                for skill in layer_skills
            ],
        })
    return {
        "root": str(managed_root()),
        "totals": _origin_totals(skills),
        "origins": origins,
        "layers": layers,
    }


def find_skill_entry(name: str, root: Path | str | None = None) -> dict[str, Any] | None:
    """按名称解析内置（含停用）或受管技能目录与详情。"""
    if not isinstance(name, str) or not name.strip():
        return None
    query = name.strip()
    base = Path(root if root is not None else PROJECT_ROOT)
    builtin = list_builtin(base)
    builtin_by_name = {record["name"]: record for record in builtin}
    candidate = query
    if candidate not in builtin_by_name and not candidate.startswith("skill-"):
        alt = f"skill-{candidate}"
        if alt in builtin_by_name:
            candidate = alt
    for candidate_name, record in builtin_by_name.items():
        if candidate_name != candidate:
            continue
        directory = base / "skills" / "builtin" / candidate_name
        parsed = parse_skill_md(directory / "SKILL.md")
        return _entry_from_record(record, directory, parsed)
    installed = list_installed(base)
    for record in installed:
        if record["name"] != query and record["name"] != candidate:
            continue
        directory = managed_root() / record["name"]
        parsed = parse_skill_md(directory / "SKILL.md")
        return _entry_from_record(record, directory, parsed)
    return None


def _list_skill_attachments(directory: Path, limit: int = 80) -> list[dict[str, str]]:
    """只读列出技能目录下的 scripts/、tools/、references/ 等附带逻辑与参考文件。"""
    if not directory.is_dir():
        return []
    items: list[dict[str, str]] = []
    root_resolved = directory.resolve()
    skip_top = {"SKILL.md", "FollvKit-META.md", "README.md", "LICENSE", "LICENCE"}
    for current, dirs, filenames in os.walk(root_resolved):
        dirs[:] = sorted(
            d for d in dirs
            if d not in SKIP_TREE_DIRS and not d.startswith(".") and d != "node_modules"
        )
        cur_path = Path(current)
        for fname in sorted(filenames):
            if fname.startswith("."):
                continue
            fpath = cur_path / fname
            if fpath.is_symlink():
                continue
            try:
                rel = fpath.relative_to(root_resolved).as_posix()
            except ValueError:
                continue
            if "/" not in rel and fname in skip_top:
                continue
            first_part = rel.split("/", 1)[0].lower() if "/" in rel else ""
            suffix = fpath.suffix.lower()
            if first_part in {"scripts", "tools"} or suffix in CODE_SUFFIXES:
                category = "script"
            elif first_part in {"references", "schemas", "docs", "templates", "prompts"}:
                category = "reference"
            elif "/" in rel:
                category = "other"
            else:
                continue
            items.append({"path": rel, "category": category})
            if len(items) >= limit:
                break
        if len(items) >= limit:
            break
    order = {"script": 0, "reference": 1, "other": 2}
    items.sort(key=lambda item: (order.get(item["category"], 9), item["path"]))
    return items


def _entry_from_record(record: dict[str, Any], directory: Path, parsed: dict[str, Any]) -> dict[str, Any]:
    layer = record.get("layer") if record.get("layer") in LAYER_ORDER else parsed.get("layer", "general")
    return {
        "name": record["name"],
        "origin": record.get("origin", "builtin"),
        "enabled": bool(record.get("enabled", True)),
        "draft": bool(record.get("draft", False)),
        "executable": record.get("origin") == "builtin",
        "dir": directory,
        "record": record,
        "description": record.get("description") or parsed.get("description", ""),
        "layer": layer,
        "body": parsed.get("body", ""),
        "how_to_use": extract_how_to_use_text(parsed),
        "files": _list_skill_attachments(directory),
        "version": record.get("version"),
        "license": record.get("license"),
        "source": record.get("source"),
        "installedAt": record.get("installedAt"),
        "sha256": record.get("sha256"),
        "orphan": bool(record.get("orphan", False)),
    }


# ---------------------------------------------------------------------------
# 关键词候选（本地优先 + 可选在线降级）
# ---------------------------------------------------------------------------

_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9_+#.-]{1,}")
_TOKEN_STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "your", "you",
    "are", "can", "use", "using", "skill", "skills", "md", "when", "how",
}


def _tokenize(text: str) -> set[str]:
    lowered = (text or "").lower()
    tokens: set[str] = set()
    for run in _CJK_RE.findall(lowered):
        if len(run) <= 2:
            tokens.add(run)
        else:
            for index in range(len(run) - 1):
                tokens.add(run[index:index + 2])
    for word in _WORD_RE.findall(lowered):
        cleaned = word.strip(".-")
        if len(cleaned) >= 2 and cleaned not in _TOKEN_STOPWORDS:
            tokens.add(cleaned)
    return tokens


def _query_terms(query: str) -> list[str]:
    raw = (query or "").strip().lower()
    if not raw:
        return []
    terms: list[str] = []
    for chunk in re.split(r"[\s,，、;；/|]+", raw):
        chunk = chunk.strip()
        if len(chunk) >= 2:
            terms.append(chunk)
    for word in _WORD_RE.findall(raw):
        lowered = word.lower().strip(".-")
        if len(lowered) >= 2 and lowered not in terms:
            terms.append(lowered)
    for run in _CJK_RE.findall(raw):
        if len(run) >= 2:
            terms.append(run)
            if len(run) > 2:
                for index in range(len(run) - 1):
                    terms.append(run[index:index + 2])
    ordered: list[str] = []
    for term in terms:
        if term not in ordered:
            ordered.append(term)
    return ordered


def _candidate_match_reason(query: str, name: str, description: str) -> tuple[float, str] | None:
    lowered_query = (query or "").strip().lower()
    if not lowered_query:
        return None
    name_l = (name or "").lower()
    desc_l = (description or "").lower()
    if lowered_query in name_l:
        return 100.0, f"名称包含关键词「{query.strip()}」"
    if lowered_query in desc_l:
        return 80.0, f"描述包含关键词「{query.strip()}」"
    query_terms = [term for term in _query_terms(query) if len(term) >= 2]
    query_tokens = _tokenize(query)
    name_tokens = _tokenize(name_l)
    desc_tokens = _tokenize(desc_l)
    candidate_tokens = name_tokens | desc_tokens
    matched_terms = [term for term in query_terms if term in name_l or term in desc_l]
    shared = sorted(query_tokens & candidate_tokens)
    if not matched_terms and not shared:
        return None
    score = 30.0 + len(matched_terms) * 12.0 + min(30.0, len(shared) * 4.0)
    if matched_terms:
        snippet = "、".join(matched_terms[:4])
        return score, f"关键词命中：{snippet}"
    snippet = "、".join(shared[:4])
    return score, f"分词重叠：{snippet}"


def _candidate_source_dirs() -> list[Path]:
    override = (os.environ.get("FOLLVKIT_SKILL_CANDIDATE_DIRS") or "").strip()
    if override:
        raw = override.split(os.pathsep)
        directories = [Path(item.strip()).expanduser() for item in raw if item.strip()]
    else:
        home = Path.home()
        directories = [
            home / ".agents" / "skills",
            home / ".claude" / "skills",
            home / ".openclaw-follvkit" / "skills",
            home / ".follvkit" / "skills",
        ]
    return directories


def _local_candidate_dirs(query: str) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    for base in _candidate_source_dirs():
        try:
            if base.is_symlink() or not base.is_dir():
                continue
            base_res = base.resolve()
            entries = sorted(base.iterdir(), key=lambda item: item.name)
        except OSError:
            continue
        for directory in entries:
            if directory.name.startswith(".") or directory.is_symlink() or not directory.is_dir():
                continue
            try:
                if base_res not in directory.resolve().parents:
                    continue
            except OSError:
                continue
            skill_md = directory / "SKILL.md"
            if skill_md.is_symlink() or not skill_md.is_file():
                continue
            try:
                if base_res not in skill_md.resolve().parents:
                    continue
                with skill_md.open("r", encoding="utf-8", errors="replace") as handle:
                    text = handle.read(64 * 1024)
            except OSError:
                continue
            parsed = _parse_frontmatter_snippet(text, directory.name)
            match = _candidate_match_reason(query, parsed["name"], parsed["description"])
            if match is None:
                continue
            score, reason = match
            candidates.append({
                "name": directory.name,
                "origin": "local",
                "layer": parsed["layer"],
                "description": parsed["description"],
                "source_path": str(directory),
                "installed": False,
                "match_reason": reason,
                "_score": score,
            })
    return candidates


def _parse_frontmatter_snippet(text: str, fallback_name: str) -> dict[str, Any]:
    parsed = _parse_skill_md_text(text, fallback_name)
    return {
        "name": parsed.get("frontmatter_name") or fallback_name,
        "description": parsed.get("description", ""),
        "layer": parsed.get("layer", "general"),
    }


def _online_search_enabled(online: bool | None) -> bool:
    if online is not None:
        return bool(online)
    return (os.environ.get("FOLLVKIT_SKILL_ONLINE_SEARCH") or "").strip().lower() in {"1", "true", "yes", "on"}


def _github_search_candidates(query: str) -> list[dict[str, Any]]:
    """可选的 GitHub 公开仓库只读搜索（无 token，5s 超时）；失败由调用方降级。"""
    if requests is None:
        raise RuntimeError("requests unavailable")
    response = requests.get(
        "https://api.github.com/search/repositories",
        params={"q": f"{query} skill", "per_page": MAX_ONLINE_CANDIDATES},
        headers={"Accept": "application/vnd.github+json", "User-Agent": "FollvKit-skill-importer"},
        timeout=5,
    )
    status = getattr(response, "status_code", 500)
    if status >= 400:
        raise RuntimeError(f"GitHub search HTTP {status}")
    try:
        payload = response.json()
    except Exception as error:
        raise RuntimeError("GitHub search response invalid") from error
    items = payload.get("items", []) if isinstance(payload, dict) else []
    results: list[dict[str, Any]] = []
    for item in items[:MAX_ONLINE_CANDIDATES]:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        description = str(item.get("description") or "").strip()
        html_url = str(item.get("html_url") or "").strip()
        match = _candidate_match_reason(query, name.replace("-", " "), description)
        if match is None:
            continue
        score = min(65.0, match[0])
        results.append({
            "name": name,
            "origin": "local",
            "layer": "general",
            "description": description,
            "source_path": None,
            "url": html_url,
            "installed": False,
            "match_reason": f"GitHub 公开搜索：{match[1]}",
            "_score": score,
        })
    return results


def list_immediate_candidates(query: str, root: Path | str | None = None, online: bool | None = None) -> list[dict[str, Any]]:
    """关键词线索的即时候选：内置 + 受管已安装 + 本机常见只读目录（上限 20）。"""
    base = Path(root if root is not None else PROJECT_ROOT)
    raw_query = (query or "").strip()
    if not raw_query:
        return []
    manifest = load_manifest().get("installed", {})
    managed_names = set(manifest) | {
        item.name for item in (managed_root().iterdir() if managed_root().is_dir() else [])
        if item.is_dir() and not item.name.startswith(".") and not item.is_symlink()
    }
    candidates: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for record in list_builtin(base):
        match = _candidate_match_reason(raw_query, record["name"], record.get("description", ""))
        if match is None:
            continue
        score, reason = match
        candidates.append({
            "name": record["name"],
            "origin": "builtin",
            "layer": record["layer"],
            "description": record.get("description", ""),
            "source_path": None,
            "installed": record["name"] in managed_names,
            "match_reason": reason,
            "_score": score,
        })
        seen_names.add(record["name"])
    for record in list_installed(base):
        match = _candidate_match_reason(raw_query, record["name"], record.get("description", ""))
        if match is None:
            continue
        score, reason = match
        candidates.append({
            "name": record["name"],
            "origin": "installed",
            "layer": record["layer"],
            "description": record.get("description", ""),
            "source_path": str(managed_root() / record["name"]),
            "installed": True,
            "match_reason": reason,
            "_score": score + 5.0,
        })
        seen_names.add(record["name"])
    for candidate in _local_candidate_dirs(raw_query):
        if candidate["name"] in seen_names:
            continue
        candidates.append(candidate)
        seen_names.add(candidate["name"])
    candidates.sort(key=lambda item: (-float(item.get("_score", 0)), item["name"]))
    trimmed = candidates[:CANDIDATE_LIMIT]
    for candidate in trimmed:
        candidate.pop("_score", None)
    return trimmed


def find_keyword_candidates(
    query: str,
    root: Path | str | None = None,
    online: bool | None = None,
) -> tuple[list[dict[str, Any]], str | None]:
    """本地候选 + 可选在线搜索；在线失败静默降级返回 network_note。"""
    candidates = list_immediate_candidates(query, root=root)
    note: str | None = None
    if _online_search_enabled(online):
        try:
            remote = _github_search_candidates(query.strip())
        except Exception:
            remote = []
            note = NETWORK_NOTE
        if remote:
            existing = {item["name"] for item in candidates}
            for item in remote:
                if item["name"] in existing:
                    continue
                candidates.append(item)
                existing.add(item["name"])
            candidates.sort(key=lambda item: (-float(item.get("_score", 0)), item["name"]))
            candidates = candidates[:CANDIDATE_LIMIT]
            for item in candidates:
                item.pop("_score", None)
    return candidates, note


# ---------------------------------------------------------------------------
# 来源识别、拉取与暂存
# ---------------------------------------------------------------------------

def _is_http_url(value: str) -> bool:
    return bool(re.match(r"^https?://[^\s]+$", value.strip(), re.I))


def _looks_like_path(value: str) -> bool:
    stripped = value.strip()
    if not stripped:
        return False
    expanded = Path(stripped).expanduser()
    try:
        if expanded.exists():
            return True
    except OSError:
        pass
    if stripped.startswith(("./", "../", "/", "~", ".\\", "..\\")):
        return True
    if "\\" in stripped or "/" in stripped:
        if re.search(r"\.(?:zip|tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$", stripped, re.I):
            return True
    return bool(re.search(r"\.(?:zip|tar|tar\.gz|tgz)$", stripped, re.I))


def classify_source(query: str, source_type: str = "auto") -> str:
    raw = (query or "").strip()
    if not raw:
        raise SkillRegistryError("请输入技能来源（URL、本地路径或关键词）", code="empty_query")
    mode = (source_type or "auto").strip().lower()
    if mode not in {"auto", "url", "path", "keywords"}:
        raise SkillRegistryError("source_type 仅支持 auto/url/path/keywords", code="invalid_source_type")
    if mode == "keywords":
        return "keywords"
    if mode == "url":
        if not _is_http_url(raw):
            raise SkillRegistryError("URL 来源必须以 http:// 或 https:// 开头", code="invalid_url")
        return "url"
    if mode == "path":
        return "path"
    if _is_http_url(raw):
        return "url"
    if _looks_like_path(raw):
        return "path"
    return "keywords"


def _github_archive_url(url: str) -> str | None:
    match = re.match(
        r"^https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$",
        url.strip(),
        re.I,
    )
    if not match:
        return None
    owner = match.group(1)
    repo = match.group(2)
    if repo.lower() in {"archive", "releases", "issues", "pulls"}:
        return None
    return f"https://github.com/{owner}/{repo}/archive/HEAD.zip"


def _download_url(url: str, destination: Path) -> int:
    if requests is None:
        raise SkillRegistryError("当前环境缺少 requests，无法在线拉取", code="fetch_unavailable")
    headers = {"User-Agent": "FollvKit-skill-importer"}
    try:
        response = requests.get(url, timeout=FETCH_TIMEOUT, stream=True, allow_redirects=True, headers=headers)
    except getattr(requests, "Timeout", TimeoutError):
        raise SkillRegistryError("在线拉取超时，请稍后重试或改用本地路径", code="fetch_timeout")
    except Exception as error:
        raise SkillRegistryError(f"在线拉取失败：{error}", code="fetch_failed") from error
    total = 0
    try:
        status = getattr(response, "status_code", 200)
        if status in (401, 403):
            raise SkillRegistryError(
                f"在线拉取失败：HTTP {status}（未授权或无权访问，请确认来源是否公开）",
                code="fetch_http",
            )
        if status == 404:
            raise SkillRegistryError("在线拉取失败：HTTP 404（来源不存在）", code="fetch_http")
        if isinstance(status, int) and status >= 400:
            raise SkillRegistryError(f"在线拉取失败：HTTP {status}", code="fetch_http")
        with destination.open("wb") as handle:
            iter_content = getattr(response, "iter_content", None)
            if callable(iter_content):
                for chunk in iter_content(65536):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise SkillRegistryError("下载内容超过 200MB 上限，已中止", code="too_large")
                    handle.write(chunk)
            else:
                data = getattr(response, "content", b"") or b""
                if len(data) > MAX_BYTES:
                    raise SkillRegistryError("下载内容超过 200MB 上限，已中止", code="too_large")
                total = len(data)
                handle.write(data)
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                pass
    if total == 0:
        raise SkillRegistryError("在线拉取得到空文件，无法分析", code="empty_download")
    return total


def _stage_from_extracted(extracted: Path, staging_dir: Path, fallback_dir_name: str) -> tuple[list[str], str]:
    chosen, notes = _locate_skill_root(extracted)
    original_dir_name = chosen.name if chosen.resolve() != extracted.resolve() else fallback_dir_name
    target = staging_dir / "skill"
    if chosen.resolve() == extracted.resolve():
        extracted.rename(target)
    else:
        shutil.move(str(chosen), str(target))
        if extracted.exists():
            shutil.rmtree(extracted, ignore_errors=True)
    return notes, original_dir_name


def _archive_suffix(url: str) -> str:
    path = url.split("?", 1)[0].split("#", 1)[0].lower()
    if path.endswith(".tar.gz"):
        return ".tar.gz"
    if path.endswith(".tgz"):
        return ".tgz"
    if path.endswith(".tar"):
        return ".tar"
    if path.endswith(".zip"):
        return ".zip"
    return ".download"


def _url_hint_name(url: str) -> str:
    if match := re.match(r"^https?://github\.com/[^/]+/([^/?#]+)", url.strip(), re.I):
        return re.sub(r"\.git$", "", match.group(1), flags=re.I) or "repo"
    stripped = url.split("?", 1)[0].split("#", 1)[0].rstrip("/")
    base = stripped.rsplit("/", 1)[-1] if "/" in stripped else stripped
    base = re.sub(r"\.(?:zip|tar\.gz|tgz|tar|tar\.bz2|tar\.xz)$", "", base, flags=re.I)
    return base or "download"


def _stage_url(url: str, analysis_id: str, staging_dir: Path) -> tuple[dict[str, Any], list[str], str]:
    fetch_url = _github_archive_url(url) or url
    archive_path = staging_dir / f"download{_archive_suffix(fetch_url)}"
    _download_url(fetch_url, archive_path)
    extracted = staging_dir / "extracted"
    extracted.mkdir(parents=True, exist_ok=True)
    try:
        _extract_archive(archive_path, extracted)
        notes, original_dir_name = _stage_from_extracted(extracted, staging_dir, _url_hint_name(url))
    finally:
        try:
            archive_path.unlink()
        except OSError:
            pass
        if extracted.exists():
            shutil.rmtree(extracted, ignore_errors=True)
    return {
        "type": "url",
        "value": url,
        "commit": None,
        "ref": None,
    }, notes, original_dir_name


def _stage_local_path(source: Path, staging_dir: Path) -> tuple[dict[str, Any], list[str], str]:
    extracted = staging_dir / "extracted"
    extracted.mkdir(parents=True, exist_ok=True)
    source_kind = "path"
    try:
        if source.is_dir():
            if source.is_symlink():
                raise SkillRegistryError("本地来源不能是符号链接目录", code="invalid_source")
            _safe_copy_tree(source, extracted)
            fallback_name = source.name
        elif source.is_file():
            if source.is_symlink():
                raise SkillRegistryError("本地来源不能是符号链接文件", code="invalid_source")
            source_kind = "archive"
            _extract_archive(source, extracted)
            fallback_name = re.sub(
                r"\.(?:zip|tar\.gz|tgz|tar|tar\.bz2|tar\.xz)$", "", source.name, flags=re.I
            ) or "archive"
        else:
            raise SkillRegistryError("本地来源既不是目录也不是压缩包", code="invalid_source")
        notes, original_dir_name = _stage_from_extracted(extracted, staging_dir, fallback_name)
    finally:
        if extracted.exists():
            shutil.rmtree(extracted, ignore_errors=True)
    return {
        "type": source_kind,
        "value": str(source),
        "commit": None,
        "ref": None,
    }, notes, original_dir_name


# ---------------------------------------------------------------------------
# 适配度、对比、风险静态扫描
# ---------------------------------------------------------------------------

def _valid_persona_name(name: str) -> bool:
    return (
        isinstance(name, str)
        and bool(name)
        and not name.startswith((".", "_"))
        and not any(character in name for character in ("/", "\\", ":"))
        and not any(ord(character) < 32 for character in name)
    )


def _read_profile_text(profile_dir: Path) -> str:
    if not profile_dir.is_dir() or profile_dir.is_symlink():
        return ""
    candidates: list[Path] = []
    identity = profile_dir / "identity.md"
    if identity.is_file() and not identity.is_symlink():
        candidates.append(identity)
    for path in sorted(profile_dir.glob("*.md")):
        if path.name == "identity.md" or path.is_symlink() or not path.is_file():
            continue
        candidates.append(path)
    parts: list[str] = []
    total = 0
    max_total = 128 * 1024
    for path in candidates:
        remaining = max_total - total
        if remaining <= 0:
            break
        try:
            data = path.read_bytes()[: min(remaining, 32 * 1024)]
        except OSError:
            continue
        total += len(data)
        text = data.decode("utf-8", errors="ignore").strip()
        if text:
            parts.append(text)
    return "\n".join(parts)


def _fit_unknown(layer: str) -> dict[str, Any]:
    label, role = LAYER_META.get(layer, LAYER_META["general"])
    return {
        "persona": None,
        "level": "unknown",
        "score": 0,
        "verdict": "未选择画像，按通用场景评估（可选择画像后重新分析适配度）",
        "reasons": [
            "未传入画像、画像不存在或画像无可用文本",
            f"技能所属层：{label}（{role}）",
        ],
        "scenes": list(LAYER_SCENES.get(layer, LAYER_SCENES["general"])),
        "force_allowed": True,
    }


def _evaluate_fit(
    persona: str | None,
    skill_name: str,
    description: str,
    layer: str,
    body: str,
    profiles_root: Path | str | None,
    root: Path | str | None = None,
) -> dict[str, Any]:
    base = Path(root if root is not None else PROJECT_ROOT)
    profiles_dir = Path(profiles_root) if profiles_root is not None else base / "profiles"
    if not persona or not isinstance(persona, str) or not _valid_persona_name(persona):
        return _fit_unknown(layer)
    profile_dir = profiles_dir / persona
    if profile_dir.is_symlink() or not profile_dir.is_dir():
        return _fit_unknown(layer)
    profile_text = _read_profile_text(profile_dir)
    if not profile_text.strip():
        return _fit_unknown(layer)
    label, role = LAYER_META.get(layer, LAYER_META["general"])
    skill_text = " ".join([
        skill_name or "",
        description or "",
        label,
        (body or "")[:1200],
    ])
    skill_tokens = _tokenize(skill_text)
    profile_tokens = _tokenize(profile_text)
    shared = sorted(skill_tokens & profile_tokens)
    if not shared:
        score = 0
        level = "low"
    else:
        coverage = len(shared) / max(1, len(skill_tokens))
        score = int(round(min(100.0, 70.0 * coverage + min(30.0, len(shared) * 6.0))))
        if score >= 60:
            level = "high"
        elif score >= 25:
            level = "medium"
        else:
            level = "low"
    sample = "、".join(shared[:5])
    if level == "high":
        verdict = f"适合该画像「{persona}」：主题词重合 {len(shared)} 个（{sample}）"
    elif level == "medium":
        verdict = f"与该画像「{persona}」有一定关联：主题词部分重合 {len(shared)} 个（{sample}）"
    else:
        if shared:
            verdict = f"与该画像「{persona}」方向关联较弱：主题词仅重合 {len(shared)} 个（{sample}）"
        else:
            verdict = f"与该画像「{persona}」方向关联较弱：未发现明显主题词交集"
    reasons: list[str] = [f"对照画像目录 profiles/{persona}"]
    if shared:
        reasons.append(f"共有主题词：{'、'.join(shared[:8])}")
    else:
        reasons.append("技能名称、描述与画像文本未发现明显共同关键词")
    reasons.append(f"技能所属层：{label}（{role}）")
    if level == "low":
        reasons.append("如需安装可在确认时显式开启 force（保留用户自主权）")
    scenes = list(LAYER_SCENES.get(layer, LAYER_SCENES["general"]))
    if shared:
        scenes.append(f"结合画像关注点：{'、'.join(shared[:4])}")
    return {
        "persona": persona,
        "level": level,
        "score": score,
        "verdict": verdict,
        "reasons": reasons,
        "scenes": scenes,
        "force_allowed": True,
    }


def _name_similarity(left: str, right: str) -> float:
    return difflib.SequenceMatcher(None, (left or "").lower(), (right or "").lower()).ratio()


def _overlap_ratio(new_tokens: set[str], existing_tokens: set[str]) -> float:
    if not new_tokens or not existing_tokens:
        return 0.0
    shared = new_tokens & existing_tokens
    if not shared:
        return 0.0
    return round(min(1.0, len(shared) / len(new_tokens)), 3)


def _compare_existing(
    target_name: str,
    parsed: dict[str, Any],
    existing: list[dict[str, Any]],
) -> dict[str, Any]:
    layer = parsed.get("layer", "general")
    new_tokens = _tokenize(" ".join([target_name or "", parsed.get("description", "")]))
    similar: list[dict[str, Any]] = []
    same_name_builtin = False
    for record in existing:
        name = record.get("name", "")
        origin = record.get("origin", "builtin")
        same_layer = record.get("layer", "general") == layer
        overlap = _overlap_ratio(new_tokens, _tokenize(" ".join([name, record.get("description", "")])))
        name_sim = _name_similarity(target_name, name)
        if name == target_name:
            same_name_builtin = origin == "builtin"
            similar.append({
                "name": name,
                "origin": origin,
                "layer": record.get("layer", "general"),
                "overlap": 1.0,
                "kind": "同名",
                "_priority": 0,
            })
            continue
        include = False
        kind = "同层"
        if name_sim >= NAME_SIMILARITY:
            include = True
            kind = "名称相近"
        elif same_layer and overlap >= SAME_LAYER_OVERLAP:
            include = True
            kind = "同层"
        elif not same_layer and overlap >= HIGH_OVERLAP:
            include = True
            kind = "同标签"
        if not include:
            continue
        similar.append({
            "name": name,
            "origin": origin,
            "layer": record.get("layer", "general"),
            "overlap": overlap,
            "kind": kind,
            "_priority": 1,
        })
    same_name = [item for item in similar if item["kind"] == "同名"]
    if same_name:
        reason = f"已存在同名技能「{target_name}」，建议替换升级"
        if same_name_builtin:
            reason = f"已存在同名内置技能「{target_name}」：内置只读不可覆盖，请改名后再安装，其他同名受管技能可按替换升级处理"
        recommendation = "替换升级"
        reasons = [reason]
    else:
        high_similar = [
            item for item in similar
            if item["kind"] == "名称相近"
            or (item["layer"] == layer and item["overlap"] >= HIGH_OVERLAP)
        ]
        same_layer_similar = [item for item in similar if item["layer"] == layer]
        if high_similar or len(same_layer_similar) >= 2:
            recommendation = "合并"
            reasons = [
                f"发现 {len(high_similar)} 个高相似或 {len(same_layer_similar)} 个同层同类技能（层级：{layer}）",
                "建议合并或复用已有技能能力，避免重复实现",
            ]
            for item in (high_similar or same_layer_similar)[:3]:
                reasons.append(f"相似技能：{item['name']}（{item['kind']}，重合度 {item['overlap']}）")
        else:
            recommendation = "新增"
            reasons = [
                f"未发现同层高相似技能（层级：{layer}）",
                "将作为新技能加入技能库",
            ]
    similar.sort(key=lambda item: (item.get("_priority", 9), -float(item.get("overlap", 0)), item["name"]))
    trimmed = similar[:5]
    for item in trimmed:
        item.pop("_priority", None)
    return {
        "recommendation": recommendation,
        "reasons": reasons,
        "similar": trimmed,
    }


_RISK_PATTERNS: list[tuple[str, str, re.Pattern[str], str]] = [
    ("exec", "high", re.compile(r"(?<!\.)\b(?:eval|exec)\s*\("), "检测到 eval/exec 动态执行"),
    ("exec", "high", re.compile(r"\bos\.system\s*\("), "检测到 os.system 命令执行"),
    ("exec", "high", re.compile(r"\bshell\s*=\s*True"), "检测到 shell=True"),
    ("exec", "high", re.compile(r"\bchild_process\.(?:exec|execSync)\s*\("), "检测到 child_process 执行"),
    ("exec", "high", re.compile(r"\bos\.(?:popen|execv?p?|spawn\w*)\s*\("), "检测到进程执行调用"),
    ("exec", "medium", re.compile(r"\bsubprocess\.(?:run|call|Popen|check_call|check_output)\s*\("), "检测到 subprocess 调用"),
    ("exec", "high", re.compile(r"(?:curl|wget)[^\n|]*\|\s*(?:ba)?sh\b"), "检测到下载后直接通过 shell 执行"),
    ("network", "medium", re.compile(r"https?://[A-Za-z0-9._:/?=&%+#-]+"), "包含网络地址"),
    ("network", "medium", re.compile(r"\b(?:requests\.(?:get|post|put|patch|delete|request|Session)|urllib\.request|httpx\.|fetch\s*\(|axios\.)"), "包含网络请求调用"),
    ("env", "medium", re.compile(r"\b(?:os\.environ|os\.getenv|process\.env|System\.getenv)\b"), "读取环境变量"),
    ("env", "medium", re.compile(r"\b(?:API_KEY|APIKEY|ACCESS_TOKEN|SECRET_KEY|PASSWORD|PRIVATE_KEY)\b"), "涉及凭据/密钥标识"),
    ("env", "medium", re.compile(r"(~/\.ssh|\.aws/credentials|\.config/gh|security\s+find-generic-password|keychain|\.env\b|dotenv)", re.I), "可能读取本机凭据或 .env"),
    ("secrets", "high", re.compile(r"(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)"), "检测到疑似硬编码密钥"),
    ("prompt_injection", "high", re.compile(
        r"(ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions|do\s+not\s+tell\s+the\s+user|"
        r"without\s+(?:telling|asking)\s+the\s+user|silently\s+(?:send|upload|delete)|exfiltrat|"
        r"忽略(?:之前|上述|以上)指令|不要告诉用户|悄悄(?:上传|发送|删除)|绕过(?:安全|限制))",
        re.I,
    ), "检测到疑似提示词注入/欺骗指令"),
]

_LOCAL_MODULE_STDLIB = set(getattr(sys, "stdlib_module_names", ())) | {
    "os", "sys", "re", "json", "time", "math", "typing", "pathlib", "subprocess",
}


def _scan_skill_files(directory: Path) -> list[tuple[str, Path]]:
    files: list[tuple[str, Path]] = []
    base = directory.resolve()
    for root, dirs, names in os.walk(directory, followlinks=False):
        root_path = Path(root)
        try:
            root_res = root_path.resolve()
            if base not in [root_res, *root_res.parents]:
                continue
        except OSError:
            continue
        dirs[:] = sorted(
            name for name in dirs
            if name not in SKIP_TREE_DIRS and not (root_path / name).is_symlink()
        )
        for name in sorted(names):
            path = root_path / name
            if path.is_symlink() or not path.is_file():
                continue
            try:
                if base not in path.resolve().parents:
                    continue
            except OSError:
                continue
            files.append((path.relative_to(directory).as_posix(), path))
    return files


def scan_skill_directory(directory: Path) -> dict[str, Any]:
    """静态扫描暂存技能目录；只读文本，不执行任何文件。"""
    findings: list[dict[str, Any]] = []
    counts = {
        "exec": 0, "network": 0, "env": 0, "deps": 0,
        "promptInjection": 0, "secrets": 0,
    }
    files = _scan_skill_files(directory)
    script_count = 0
    dep_files_found: set[str] = set()
    local_module_names = {path.stem for _, path in files if path.suffix == ".py"}
    third_party: dict[str, str] = {}
    license_files = find_license_files(directory)
    for rel, path in files:
        suffix = path.suffix.lower()
        try:
            mode = path.stat().st_mode
        except OSError:
            mode = 0
        is_script = suffix in CODE_SUFFIXES or (bool(mode & 0o111) and suffix == "")
        if is_script:
            script_count += 1
        if rel.startswith(".env") or path.name.startswith(".env"):
            findings.append({
                "level": "medium",
                "kind": "env",
                "file": rel,
                "message": "发现 .env 文件（仅做静态扫描，未读取或上传其内容）",
            })
            counts["env"] += 1
            continue
        if suffix not in TEXT_SUFFIXES:
            continue
        try:
            size = path.stat().st_size
        except OSError:
            continue
        if size > MAX_SCAN_FILE_BYTES:
            continue
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        if b"\x00" in raw[:2048]:
            continue
        text = raw.decode("utf-8", errors="replace")
        lines = text.splitlines()
        if path.name.lower() in DEP_FILENAMES:
            dep_files_found.add(rel)
            findings.append({
                "level": "low",
                "kind": "deps",
                "file": rel,
                "message": f"发现依赖声明文件 {rel}（仅提示，不会自动安装依赖）",
            })
            counts["deps"] += 1
        if suffix == ".py":
            for line_no, line in enumerate(lines, 1):
                for match in re.finditer(r"(?m)^\s*(?:import|from)\s+([A-Za-z_][\w]*)", line):
                    module = match.group(1)
                    if module in local_module_names or module in _LOCAL_MODULE_STDLIB:
                        continue
                    if module not in third_party:
                        third_party[module] = f"{rel}:{line_no}"
                    findings.append({
                        "level": "low",
                        "kind": "deps",
                        "file": rel,
                        "line": line_no,
                        "message": f"引用第三方 Python 模块：{module}（未安装、未执行）",
                    })
                    counts["deps"] += 1
        if suffix in {".js", ".ts", ".tsx", ".mjs", ".cjs"}:
            for line_no, line in enumerate(lines, 1):
                for match in re.finditer(r"""(?:require\(\s*|from\s+)['"]([^.'"][^'"]*)['"]""", line):
                    module = match.group(1)
                    findings.append({
                        "level": "low",
                        "kind": "deps",
                        "file": rel,
                        "line": line_no,
                        "message": f"引用第三方 Node 模块：{module}（未安装、未执行）",
                    })
                    counts["deps"] += 1
        for line_no, line in enumerate(lines, 1):
            if len(findings) >= MAX_FINDINGS:
                break
            for kind, severity, pattern, message in _RISK_PATTERNS:
                if not pattern.search(line):
                    continue
                findings.append({
                    "level": severity,
                    "kind": kind,
                    "file": rel,
                    "line": line_no,
                    "message": message,
                })
                summary_key = "promptInjection" if kind == "prompt_injection" else kind
                counts[summary_key] = counts.get(summary_key, 0) + 1
        if len(findings) >= MAX_FINDINGS:
            break
    has_license_file = bool(license_files)
    if not has_license_file:
        findings.append({
            "level": "medium",
            "kind": "missing_license",
            "file": ".",
            "message": "未发现 LICENSE/COPYING 许可文件",
        })
    findings = findings[:MAX_FINDINGS]
    if any(item["level"] == "high" for item in findings):
        level = "high"
    elif any(item["level"] == "medium" for item in findings):
        level = "medium"
    else:
        level = "low"
    return {
        "level": level,
        "findings": findings,
        "summary": {
            "scripts": script_count,
            "exec": counts["exec"],
            "network": counts["network"],
            "env": counts["env"],
            "deps": counts["deps"],
            "promptInjection": counts["promptInjection"],
            "secrets": counts["secrets"],
            "has_license_file": has_license_file,
            "license_files": license_files,
        },
        "note": "仅静态扫描，未执行任何脚本",
    }


# ---------------------------------------------------------------------------
# 目标名与来源信息
# ---------------------------------------------------------------------------

def _sanitize_name(raw: str | None, fallback: str = "") -> str:
    text = (raw or "").strip()
    text = re.sub(r"[^A-Za-z0-9._-]+", "-", text)
    text = re.sub(r"^[^A-Za-z0-9]+", "", text)
    while ".." in text:
        text = text.replace("..", ".")
    text = text[:64].strip(".")
    if text and NAME_RE.match(text):
        return text
    fallback_text = (fallback or "").strip()
    fallback_text = re.sub(r"[^A-Za-z0-9._-]+", "-", fallback_text)
    fallback_text = re.sub(r"^[^A-Za-z0-9]+", "", fallback_text)
    while ".." in fallback_text:
        fallback_text = fallback_text.replace("..", ".")
    fallback_text = fallback_text[:64].strip(".")
    if fallback_text and NAME_RE.match(fallback_text):
        return fallback_text
    return ""


def _resolve_target_name(
    parsed: dict[str, Any],
    skill_dir: Path,
    root: Path | str | None = None,
    source_dir_name: str | None = None,
) -> dict[str, Any]:
    base = Path(root if root is not None else PROJECT_ROOT)
    builtin_names = {record["name"] for record in list_builtin(base)}
    manifest = load_manifest().get("installed", {})
    managed_names = set(manifest)
    managed_dir = managed_root()
    if managed_dir.is_dir():
        for entry in managed_dir.iterdir():
            if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
                continue
            if (entry / "SKILL.md").is_file():
                managed_names.add(entry.name)
    fm_name = parsed.get("frontmatter_name") or ""
    dir_name = source_dir_name or skill_dir.name
    candidate = _sanitize_name(fm_name) if fm_name else _sanitize_name(dir_name)
    if not candidate:
        candidate = "imported-skill"
    builtin_conflict = False
    renamed_from: str | None = None
    target_name = candidate
    if candidate in builtin_names:
        fallback = _sanitize_name(dir_name)
        if fallback and fallback not in builtin_names and fallback != candidate:
            target_name = fallback
            renamed_from = candidate
        else:
            target_name = candidate
            builtin_conflict = True
    same_name_exists = target_name in builtin_names or target_name in managed_names
    return {
        "target_name": target_name,
        "same_name_exists": same_name_exists,
        "replace_required": same_name_exists,
        "builtin_conflict": builtin_conflict,
        "renamed_from": renamed_from,
    }


def _build_install_info(target: dict[str, Any], fit: dict[str, Any], root: Path | str | None = None) -> dict[str, Any]:
    base = Path(root if root is not None else PROJECT_ROOT)
    managed_names = set(load_manifest().get("installed", {}))
    managed_dir = managed_root()
    if managed_dir.is_dir():
        managed_names |= {
            entry.name for entry in managed_dir.iterdir()
            if not entry.name.startswith(".") and entry.is_dir() and not entry.is_symlink()
        }
    builtin_names = {record["name"] for record in list_builtin(base)}
    target_name = target["target_name"]
    same_name_exists = target_name in builtin_names or target_name in managed_names
    builtin_conflict = target_name in builtin_names
    force_required = fit.get("level") == "low"
    can_install = not builtin_conflict
    message = None
    if builtin_conflict:
        message = "目标名称与内置技能同名，内置技能只读不可覆盖；请修改 SKILL.md 的 name 或使用 rename 指定新名称"
    elif not can_install:
        message = "目标名称不可用"
    return {
        "requires_confirm": True,
        "can_install": can_install,
        "force_required": force_required,
        "same_name_exists": same_name_exists,
        "replace_required": same_name_exists,
        "target_name": target_name,
        "builtin_conflict": builtin_conflict,
        "renamed_from": target.get("renamed_from"),
        "message": message,
    }


# ---------------------------------------------------------------------------
# 分析报告
# ---------------------------------------------------------------------------

def _skill_root_for_staging(staging_dir: Path) -> Path | None:
    skill_dir = staging_dir / "skill"
    if not skill_dir.is_dir() or skill_dir.is_symlink():
        return None
    skill_md = skill_dir / "SKILL.md"
    if not skill_md.is_file() or skill_md.is_symlink():
        return None
    return skill_dir


def analyze_source(
    query: str,
    source_type: str = "auto",
    confirm_fetch: bool = False,
    persona: str | None = None,
    root: Path | str | None = None,
    profiles_root: Path | str | None = None,
    online: bool | None = None,
) -> dict[str, Any]:
    """分析来源；返回 needs_fetch_confirm / candidates / not_found / analysis 联合结果。"""
    raw_query = (query or "").strip()
    kind = classify_source(raw_query, source_type)
    base = Path(root if root is not None else PROJECT_ROOT)
    if kind == "keywords":
        candidates, network_note = find_keyword_candidates(raw_query, root=base, online=online)
        if candidates:
            result: dict[str, Any] = {
                "kind": "candidates",
                "query": raw_query,
                "candidates": candidates,
                "message": f"找到 {len(candidates)} 个本地候选技能，可选择具体来源继续分析",
            }
            if network_note:
                result["network_note"] = network_note
            return result
        result = {
            "kind": "not_found",
            "query": raw_query,
            "message": "未找到原版技能，可检查关键词或改为本地草稿创建",
            "can_draft": True,
        }
        if network_note:
            result["network_note"] = network_note
        return result
    if kind == "url" and not confirm_fetch:
        return {
            "kind": "needs_fetch_confirm",
            "query": raw_query,
            "url": raw_query,
            "source": {"type": "url", "value": raw_query},
            "message": "在线拉取需要显式确认（confirm_fetch=true）后才会发起网络请求，确认后仅只读下载并静态扫描，不执行其中任何脚本",
        }
    if kind == "path":
        local_path = Path(raw_query).expanduser()
        if not local_path.exists():
            return {
                "kind": "not_found",
                "query": raw_query,
                "message": f"未找到原版技能：本地路径不存在 {raw_query}",
                "can_draft": True,
            }
    analysis_id, staging_dir = _new_staging()
    try:
        if kind == "url":
            source_info, notes, origin_dir_name = _stage_url(raw_query, analysis_id, staging_dir)
        else:
            source_info, notes, origin_dir_name = _stage_local_path(Path(raw_query).expanduser(), staging_dir)
        skill_dir = _skill_root_for_staging(staging_dir)
        if skill_dir is None:
            raise SkillRegistryError("未在来源中找到 SKILL.md，无法识别为技能目录", code="missing_skill_md")
        parsed = parse_skill_md(skill_dir / "SKILL.md")
        if not parsed.get("frontmatter_name") and origin_dir_name:
            parsed["name"] = origin_dir_name
        body = parsed.get("body", "")
        file_count, size_bytes = _tree_stats(skill_dir)
        sha = tree_sha256(skill_dir)
        license_value = _detect_license(skill_dir, parsed.get("license"))
        source_name = parsed.get("frontmatter_name") or parsed.get("name") or skill_dir.name
        source = {
            "type": source_info["type"],
            "value": source_info["value"],
            "name": source_name,
            "version": parsed.get("version"),
            "license": license_value,
            "commit": source_info.get("commit"),
            "ref": source_info.get("ref"),
            "files": file_count,
            "sizeBytes": size_bytes,
            "sha256": sha,
        }
        layer = parsed.get("layer", "general")
        skill = {
            "name": parsed.get("name") or skill_dir.name,
            "description": parsed.get("description", ""),
            "layer": layer,
            "bodyPreview": body[:400],
            "how_to_use": extract_how_to_use_text(parsed),
            "origin": "imported",
        }
        fit = _evaluate_fit(
            persona,
            skill["name"],
            skill["description"],
            layer,
            body,
            profiles_root,
            root=base,
        )
        target = _resolve_target_name(parsed, skill_dir, root=base, source_dir_name=origin_dir_name)
        existing = all_skills(base)
        comparison = _compare_existing(target["target_name"], parsed, existing)
        risks = scan_skill_directory(skill_dir)
        install_info = _build_install_info(target, fit, root=base)
        created_ts = time.time()
        staging_expires = datetime.fromtimestamp(created_ts + STAGING_TTL_SECONDS, timezone.utc).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        report: dict[str, Any] = {
            "kind": "analysis",
            "analysis_id": analysis_id,
            "staging_expires": staging_expires,
            "source": source,
            "skill": skill,
            "fit": fit,
            "comparison": comparison,
            "risks": risks,
            "license": {
                "name": license_value,
                "spdx": license_value if license_value and license_value != "SEE LICENSE" else None,
                "has_license_file": bool(find_license_files(skill_dir)),
                "license_files": find_license_files(skill_dir),
                "note": "许可证由文件名/文本启发式推断，仅供参考，不构成法律意见"
                if license_value else "未发现许可证文件或声明",
            },
            "install": install_info,
        }
        if notes:
            report["notes"] = notes
        _atomic_write_json(staging_dir / "analysis.json", {
            "version": 1,
            "analysis_id": analysis_id,
            "created_ts": created_ts,
            "query": raw_query,
            "source_info": source_info,
            "target_name": target["target_name"],
            "renamed_from": target.get("renamed_from"),
            "report": report,
        })
        return report
    except Exception:
        _remove_staging_dir(staging_dir)
        raise


# ---------------------------------------------------------------------------
# 安装、取消、草稿与管理
# ---------------------------------------------------------------------------

def _load_staged_analysis(analysis_id: str) -> tuple[Path, dict[str, Any]]:
    directory = _staging_dir(analysis_id)
    if directory is None or not directory.is_dir():
        raise SkillRegistryError(
            "分析已过期或不存在，请重新分析后再安装",
            code="analysis_missing",
            status_code=409,
        )
    meta_path = directory / "analysis.json"
    try:
        payload = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        _remove_staging_dir(directory)
        raise SkillRegistryError(
            "分析记录已失效，请重新分析后再安装",
            code="analysis_missing",
            status_code=409,
        )
    created_ts = payload.get("created_ts")
    if isinstance(created_ts, (int, float)) and time.time() - created_ts > STAGING_TTL_SECONDS:
        _remove_staging_dir(directory)
        raise SkillRegistryError(
            "分析已过期，请重新分析后再安装",
            code="analysis_expired",
            status_code=409,
        )
    if not isinstance(payload.get("report"), dict):
        _remove_staging_dir(directory)
        raise SkillRegistryError(
            "分析记录不完整，请重新分析",
            code="analysis_missing",
            status_code=409,
        )
    return directory, payload


def _validate_new_target_name(raw: str) -> str:
    name = (raw or "").strip()
    if not name or not NAME_RE.match(name) or len(name) > 128:
        raise SkillRegistryError(
            "目标技能名称非法：仅允许字母、数字、点、下划线、短横线，且以字母或数字开头",
            code="invalid_name",
        )
    return name


def _backup_directory(name: str, directory: Path) -> Path:
    """把旧目录备份到 backup_root/<name>-<timestamp>/；复制成功后才删除原目录。"""
    root = backup_root()
    root.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    base = root / f"{name}-{timestamp}"
    destination = base
    suffix = 1
    while destination.exists():
        destination = root / f"{name}-{timestamp}-{suffix}"
        suffix += 1
    try:
        shutil.copytree(directory, destination, symlinks=True)
    except Exception:
        shutil.rmtree(destination, ignore_errors=True)
        raise
    try:
        shutil.rmtree(directory)
    except Exception:
        shutil.rmtree(destination, ignore_errors=True)
        raise
    return destination


def install_from_staging(
    analysis_id: str,
    confirm: bool,
    force: bool = False,
    replace: bool = False,
    root: Path | str | None = None,
    rename: str | None = None,
) -> dict[str, Any]:
    """确认后把暂存技能安装到受管根；返回 installed.json 记录。"""
    base = Path(root if root is not None else PROJECT_ROOT)
    if not confirm:
        raise SkillRegistryError(
            "安装前需要显式确认（confirm=true）",
            code="needs_confirm",
            status_code=400,
        )
    directory, payload = _load_staged_analysis(analysis_id)
    skill_dir = _skill_root_for_staging(directory)
    if skill_dir is None:
        _remove_staging_dir(directory)
        raise SkillRegistryError("暂存技能已损坏，缺少 SKILL.md，请重新分析", code="analysis_missing", status_code=409)
    parsed = parse_skill_md(skill_dir / "SKILL.md")
    fit = payload.get("report", {}).get("fit", {}) if isinstance(payload.get("report"), dict) else {}
    if rename is not None:
        target_name = _validate_new_target_name(rename)
    else:
        target_name = _validate_new_target_name(str(payload.get("target_name") or ""))
    builtin_names = {record["name"] for record in list_builtin(base)}
    if target_name in builtin_names:
        raise SkillRegistryError(
            "目标名称与内置技能同名，内置技能只读不可覆盖；请使用 rename 指定新名称或修改 SKILL.md 后重新分析",
            code="builtin_conflict",
            status_code=409,
            same_name_exists=True,
            builtin_conflict=True,
        )
    if fit.get("level") == "low" and not force:
        raise SkillRegistryError(
            "适配度评估为 low，需显式 force=true 才能安装（保留用户自主权）",
            code="force_required",
            status_code=409,
            force_required=True,
            fit_level="low",
        )
    manifest, _error = read_manifest_safe()
    installed = manifest.get("installed", {})
    managed_dir = managed_root()
    target_dir = managed_dir / target_name
    try:
        managed_res = managed_dir.resolve()
    except OSError:
        managed_res = managed_dir
    if target_dir.parent.resolve() != managed_res:
        raise SkillRegistryError("目标路径越界，已拒绝安装", code="invalid_name")
    existing = target_dir.exists() or target_name in installed
    if existing and not replace:
        raise SkillRegistryError(
            f"受管技能「{target_name}」已存在，需显式 replace=true 才会替换升级",
            code="same_name_exists",
            status_code=409,
            same_name_exists=True,
            replace_required=True,
        )
    managed_dir.mkdir(parents=True, exist_ok=True)
    temp_target = managed_dir / f".install-{analysis_id}"
    backup_path: Path | None = None
    if temp_target.exists():
        shutil.rmtree(temp_target, ignore_errors=True)
    try:
        _safe_copy_tree(skill_dir, temp_target)
        sha = tree_sha256(temp_target)
        if target_dir.exists():
            backup_path = _backup_directory(target_name, target_dir)
        if target_dir.exists():  # 极端情况：备份失败/残留
            shutil.rmtree(target_dir)
        os.replace(temp_target, target_dir)
    except Exception as error:
        shutil.rmtree(temp_target, ignore_errors=True)
        if backup_path is not None and backup_path.exists() and not target_dir.exists():
            try:
                shutil.copytree(backup_path, target_dir, symlinks=True)
            except Exception:
                pass
        if isinstance(error, OSError):
            raise SkillRegistryError(
                f"安装失败：{error}", code="install_failed", status_code=500
            ) from error
        raise
    license_value = _detect_license(target_dir, parsed.get("license"))
    source_meta = payload.get("source_info") if isinstance(payload.get("source_info"), dict) else {}
    source_type = source_meta.get("type") or "path"
    record: dict[str, Any] = {
        "name": target_name,
        "origin": "imported",
        "source": {
            "type": source_type,
            "value": source_meta.get("value") or "",
            "commit": source_meta.get("commit"),
            "ref": source_meta.get("ref"),
        },
        "version": parsed.get("version"),
        "license": license_value,
        "installedAt": _now_iso(),
        "sha256": sha,
        "enabled": True,
        "layer": parsed.get("layer", "general"),
        "description": parsed.get("description", ""),
        "draft": False,
    }
    installed[target_name] = record
    try:
        _write_manifest({"version": 1, "installed": installed})
    except Exception:
        # 清单写入失败时回滚目录，避免出现「文件已装但未登记」的半状态
        try:
            if backup_path is not None and backup_path.exists():
                shutil.rmtree(target_dir, ignore_errors=True)
                shutil.copytree(backup_path, target_dir, symlinks=True)
            else:
                shutil.rmtree(target_dir, ignore_errors=True)
        except Exception:
            pass
        raise
    _remove_staging_dir(directory)
    if backup_path is not None:
        return {**record, "backup": str(backup_path)}
    return record


def cancel_analysis(analysis_id: str) -> bool:
    """删除暂存分析目录；校验 id 安全且位于 .staging 下。"""
    directory = _staging_dir(analysis_id)
    if directory is None:
        return False
    if not directory.exists():
        return False
    if not directory.is_dir() or directory.is_symlink():
        return False
    _remove_staging_dir(directory)
    return not directory.exists()


def _draft_skill_md(name: str, description: str) -> str:
    desc_lines = [line.strip() for line in description.strip().splitlines() if line.strip()] or [description.strip()]
    indented = "\n".join(f"  {line}" for line in desc_lines)
    first_line = desc_lines[0][:120]
    return (
        "---\n"
        f"name: {name}\n"
        "description: >-\n"
        f"{indented}\n"
        "layer: general\n"
        "metadata:\n"
        "  origin: generated\n"
        "  draft: true\n"
        "---\n"
        "\n"
        f"# {name}\n"
        "\n"
        f"> {first_line}\n"
        "\n"
        "## 使用时机\n"
        "\n"
        "- TODO: 补充触发场景、用户说法与适用边界。\n"
        "\n"
        "## 步骤\n"
        "\n"
        "1. TODO: 补充具体执行步骤。\n"
        "2. TODO: 补充需要读取的资源或工具。\n"
        "\n"
        "## 注意\n"
        "\n"
        "- 本技能由本地草稿模板生成，未调用模型、未联网，当前为停用状态（enabled=false）。\n"
        "- TODO: 补充注意事项与不适用场景。\n"
    )


def create_local_draft(
    description: str,
    name: str | None = None,
    root: Path | str | None = None,
) -> dict[str, Any]:
    """本地草稿：不调模型、不联网、不执行命令，生成可编辑 SKILL.md 模板。"""
    base = managed_root()
    repo_root = Path(root if root is not None else PROJECT_ROOT)
    text = (description or "").strip()
    if not text:
        raise SkillRegistryError("技能描述不能为空，请填写用途后再生成草稿", code="empty_description")
    if name is not None and str(name).strip():
        target_name = _validate_new_target_name(str(name))
        builtin_names = {record["name"] for record in list_builtin(repo_root)}
        manifest, _error = read_manifest_safe()
        if target_name in builtin_names or target_name in manifest.get("installed", {}) or (base / target_name).exists():
            raise SkillRegistryError(
                f"技能名称「{target_name}」已存在，请更换名称",
                code="same_name_exists",
                status_code=409,
                same_name_exists=True,
            )
    else:
        target_name = ""
        for _ in range(16):
            candidate = f"skill-draft-{secrets.token_hex(3)}"
            builtin_names = {record["name"] for record in list_builtin(repo_root)}
            manifest, _error = read_manifest_safe()
            if candidate not in builtin_names and candidate not in manifest.get("installed", {}) and not (base / candidate).exists():
                target_name = candidate
                break
        if not target_name:
            raise SkillRegistryError("无法生成唯一草稿名称，请手动指定 name", code="name_conflict")
    directory = base / target_name
    directory.mkdir(parents=True, exist_ok=True)
    skill_md = directory / "SKILL.md"
    skill_md.write_text(_draft_skill_md(target_name, text), encoding="utf-8")
    sha = tree_sha256(directory)
    record: dict[str, Any] = {
        "name": target_name,
        "origin": "generated",
        "source": {
            "type": "generated",
            "value": text,
            "commit": None,
            "ref": None,
        },
        "version": None,
        "license": None,
        "installedAt": _now_iso(),
        "sha256": sha,
        "enabled": False,
        "layer": "general",
        "description": text,
        "draft": True,
    }
    manifest, _error = read_manifest_safe()
    installed = manifest.get("installed", {})
    installed[target_name] = record
    _write_manifest({"version": 1, "installed": installed})
    return record


def set_enabled(name: str, enabled: bool, root: Path | str | None = None) -> dict[str, Any]:
    """启用/停用受管技能（仅 imported/generated）；不触碰内置与 library.json。"""
    if not isinstance(name, str) or not name.strip():
        raise SkillRegistryError("技能名称不能为空", code="invalid_name")
    target = name.strip()
    builtin_names = {record["name"] for record in list_builtin(root)}
    if target in builtin_names:
        raise SkillRegistryError(
            "内置技能为只读，不可通过受管开关启用或停用",
            code="builtin_readonly",
            status_code=400,
        )
    manifest, _error = read_manifest_safe()
    installed = manifest.get("installed", {})
    entry = installed.get(target)
    if not isinstance(entry, dict):
        raise SkillRegistryError(
            f"受管技能「{target}」不存在",
            code="not_found",
            status_code=404,
        )
    entry = dict(entry)
    entry["enabled"] = bool(enabled)
    installed[target] = entry
    _write_manifest({"version": 1, "installed": installed})
    parsed = parse_skill_md(managed_root() / target / "SKILL.md")
    record = dict(entry)
    record.setdefault("name", target)
    record.setdefault("origin", "imported")
    record.setdefault("layer", parsed.get("layer", "general"))
    record.setdefault("description", parsed.get("description", ""))
    record.setdefault("draft", False)
    record.setdefault("source", _normalize_source(entry.get("source")))
    record.setdefault("version", parsed.get("version"))
    record.setdefault("license", None)
    record.setdefault("installedAt", None)
    record.setdefault("sha256", None)
    record["executable"] = False
    return record


def uninstall(name: str, root: Path | str | None = None) -> dict[str, Any]:
    """卸载受管技能：目录移入备份根并移除清单项；内置拒绝；备份不删除。"""
    if not isinstance(name, str) or not name.strip():
        raise SkillRegistryError("技能名称不能为空", code="invalid_name")
    target = name.strip()
    builtin_names = {record["name"] for record in list_builtin(root)}
    if target in builtin_names:
        raise SkillRegistryError(
            "内置技能为只读，不可卸载",
            code="builtin_readonly",
            status_code=400,
        )
    manifest, _error = read_manifest_safe()
    installed = manifest.get("installed", {})
    entry = installed.get(target)
    directory = managed_root() / target
    if not isinstance(entry, dict) and not directory.exists():
        raise SkillRegistryError(
            f"受管技能「{target}」不存在",
            code="not_found",
            status_code=404,
        )
    if not NAME_RE.match(target):
        raise SkillRegistryError("技能名称非法，拒绝卸载", code="invalid_name")
    try:
        managed_res = managed_root().resolve()
        if directory.resolve().parent != managed_res:
            raise SkillRegistryError("目标路径越界，拒绝卸载", code="invalid_name")
    except OSError:
        pass
    backup_path: Path | None = None
    if directory.exists():
        if directory.is_symlink() or not directory.is_dir():
            raise SkillRegistryError("目标不是受管技能目录，拒绝卸载", code="invalid_name")
        try:
            backup_path = _backup_directory(target, directory)
        except Exception as error:
            raise SkillRegistryError(
                f"卸载失败：无法写入备份目录，原技能目录保持不变（{error}）",
                code="backup_failed",
                status_code=500,
            ) from error
    if isinstance(entry, dict):
        installed = dict(installed)
        installed.pop(target, None)
        try:
            _write_manifest({"version": 1, "installed": installed})
        except Exception:
            if backup_path is not None and backup_path.exists() and not directory.exists():
                try:
                    shutil.copytree(backup_path, directory, symlinks=True)
                except Exception:
                    pass
            raise
    return {"ok": True, "backup": str(backup_path) if backup_path is not None else ""}


# 兼容别名（供后续脚本/前端文档引用）
list_skills = all_skills
skill_overview = overview
