"""每个画像一份雷达偏好：选哪些垂类、关心哪些平台、风险怎么处理。

存 `profiles/<画像名>/radar.json`——跟画像同生共死：删画像不会留下孤儿配置，
复制/迁移画像时偏好也跟着走。没有画像（未选择）时只读默认值，不允许写。
"""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

VERSION = 1
MAX_BYTES = 64 * 1024
MAX_CATEGORIES = 40
MAX_PLATFORMS = 32
MAX_EXTRA_TERMS = 80

RISK_MODES = ("mark", "hide")


def default_prefs() -> dict:
    """没配置过时的默认：不筛类目（等于全网），风险只标记不隐藏。"""
    return {
        "version": VERSION,
        "categories": [],
        "extra_keywords": [],
        "exclude_keywords": [],
        "platforms": [],
        "risk": "mark",
        "updated": 0,
    }


def _clean_terms(values: object, limit: int) -> list[str]:
    if not isinstance(values, list):
        return []
    cleaned: list[str] = []
    for value in values[: limit * 2]:
        if not isinstance(value, str):
            continue
        term = value.strip()[:40]
        if term and term not in cleaned:
            cleaned.append(term)
        if len(cleaned) >= limit:
            break
    return cleaned


def normalize(raw: object) -> dict:
    prefs = default_prefs()
    if not isinstance(raw, dict):
        return prefs
    categories = [str(value) for value in raw.get("categories", [])
                  if isinstance(value, str) and re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", value)]
    prefs["categories"] = list(dict.fromkeys(categories))[:MAX_CATEGORIES]
    platforms = [str(value) for value in raw.get("platforms", [])
                 if isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", value)]
    prefs["platforms"] = list(dict.fromkeys(platforms))[:MAX_PLATFORMS]
    prefs["extra_keywords"] = _clean_terms(raw.get("extra_keywords"), MAX_EXTRA_TERMS)
    prefs["exclude_keywords"] = _clean_terms(raw.get("exclude_keywords"), MAX_EXTRA_TERMS)
    prefs["risk"] = raw.get("risk") if raw.get("risk") in RISK_MODES else "mark"
    updated = raw.get("updated")
    prefs["updated"] = int(updated) if isinstance(updated, (int, float)) else 0
    return prefs


def path_for(profiles_dir: Path, persona: str) -> Path | None:
    """画像名非法或画像不存在时返回 None——偏好不能写到任意路径。"""
    if not persona or persona.startswith((".", "_")) or any(ch in persona for ch in "/\\:"):
        return None
    directory = (profiles_dir / persona).resolve()
    if profiles_dir.resolve() not in directory.parents or not directory.is_dir():
        return None
    return directory / "radar.json"


def read(profiles_dir: Path, persona: str) -> dict:
    path = path_for(profiles_dir, persona)
    if path is None:
        return default_prefs()
    try:
        if path.stat().st_size > MAX_BYTES:
            return default_prefs()
        return normalize(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, UnicodeError):
        return default_prefs()


def write(profiles_dir: Path, persona: str, raw: object) -> dict:
    path = path_for(profiles_dir, persona)
    if path is None:
        raise ValueError("画像不存在或名称非法")
    prefs = normalize(raw)
    prefs["updated"] = int(time.time())
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(prefs, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return prefs


def suggest_categories(profile_text: str, categories) -> list[str]:
    """从画像正文里猜他关心哪些垂类——零成本，只是把词典在画像上跑一遍。

    结果只是「建议」：给用户一份预勾选的清单，他删改后保存才算数。
    """
    from .categories import classify  # 同包内延迟导入，避免循环

    hits: dict[str, int] = {}
    for match in classify(profile_text, categories):
        hits[match.category.id] = len(match.hits)
    return [identifier for identifier, _ in sorted(hits.items(), key=lambda row: -row[1])]
