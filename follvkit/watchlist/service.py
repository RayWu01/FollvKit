"""对标账号轻量底盘与可插拔 Skill 分析服务（RI-026）。

不依赖 FastAPI，便于 pytest 用临时目录 + 注入 fetcher / agent_runner 隔离测试。
"""
from __future__ import annotations

import os
import re
import threading
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Callable

from follvkit import skill_llm_runner
from follvkit.breakdown_studio import collector, result as result_mod
from . import parser as parser_mod, skills as skills_mod
from .store import WatchlistNotFound, WatchlistStore, WatchlistStoreError

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ROOT = PROJECT_ROOT / "outputs" / "_watchlist"
MAX_COMPARE_ACCOUNTS = 5
DEFAULT_AGENT_TIMEOUT = 25.0
_AGENT_ERROR_PREFIXES = ("❌", "⏱️", "⏳", "（无输出）")


def _now() -> float:
    return time.time()


def _clean(value: Any, limit: int = 4000) -> str:
    return str(value or "").strip()[:limit]


def _clean_tags(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        parts = re.split(r"[,，、;；\s]+", raw.strip())
    elif isinstance(raw, (list, tuple, set)):
        parts = [str(item).strip() for item in raw]
    else:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for part in parts:
        token = part.strip("#").strip()[:32]
        if token and token not in seen:
            seen.add(token)
            out.append(token)
        if len(out) >= 12:
            break
    return out


def _clean_metrics(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    allowed = (
        "followers",
        "works_count",
        "likes_total",
        "avg_interactions",
        "update_freq",
        "last_post_title",
        "last_post_at",
    )
    out: dict[str, str] = {}
    for key in allowed:
        val = raw.get(key)
        if val is None:
            continue
        text = str(val).strip()[:120]
        if text:
            out[key] = text
    return out


def _clean_updates(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw[:30]:
        if not isinstance(item, dict):
            continue
        title = _clean(item.get("title"), 200)
        summary = _clean(item.get("summary"), 600)
        if not title and not summary:
            continue
        out.append({
            "id": _clean(item.get("id"), 40) or f"upd_{uuid.uuid4().hex[:10]}",
            "title": title or summary[:60],
            "summary": summary,
            "publishedAt": _clean(item.get("publishedAt") or item.get("published_at"), 40),
            "metricsText": _clean(item.get("metricsText") or item.get("metrics_text"), 120),
            "url": _clean(item.get("url"), 1024),
            "recordedAt": float(item.get("recordedAt") or item.get("recorded_at") or _now()),
        })
    return out


def _token_estimate(prompt_chars: int, account_count: int, engine: str) -> dict[str, Any]:
    """K 级 Token 粗估：本地结构化兜底固定 0，不假装调用大模型。"""
    if engine != "agent":
        return {
            "engine": "local",
            "callsModel": False,
            "inputTokens": 0,
            "outputTokens": 0,
            "totalTokens": 0,
            "note": "本地结构化分析不调用模型，不产生 Token 消耗。",
        }
    count = max(1, min(MAX_COMPARE_ACCOUNTS, int(account_count or 1)))
    input_tokens = max(600, int(prompt_chars * 0.75) + 400 + count * 180)
    output_tokens = 900 + count * 350
    return {
        "engine": "agent",
        "callsModel": True,
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "totalTokens": input_tokens + output_tokens,
        "note": "按账号公开资料、备注与 Skill 指令字数粗估；实际消耗以运行时模型账单为准。",
    }


def _read_persona_summary(personas_dir: Path, persona: str) -> str:
    name = _clean(persona, 120)
    if not name or not personas_dir.is_dir():
        return ""
    candidate = (personas_dir / name).resolve()
    try:
        candidate.relative_to(personas_dir.resolve())
    except ValueError:
        return ""
    if not candidate.is_dir():
        return ""
    parts: list[str] = []
    for filename, label in (
        ("identity.md", "定位"),
        ("platforms.md", "运营平台"),
        ("style.md", "风格调性"),
        ("audience.md", "受众画像"),
    ):
        path = candidate / filename
        if path.is_file():
            try:
                content = path.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                content = ""
            if content:
                parts.append(f"- {label}：{content[:500]}")
    return "\n".join(parts)


class WatchlistService:
    def __init__(
        self,
        *,
        root: str | Path | None = None,
        store: WatchlistStore | None = None,
        fetcher: Callable[..., collector.PageResult] | None = None,
        ideas_read: Callable[[], list[dict]] | None = None,
        ideas_write: Callable[[list[dict]], None] | None = None,
        ideas_lock: Any = None,
        personas_dir: str | Path | None = None,
        agent_runner: Callable[..., str] | None = None,
        agent_info: Callable[[], dict] | None = None,
        project_root: str | Path | None = None,
        agent_timeout: float | None = None,
    ) -> None:
        env_root = os.environ.get("FOLLVKIT_WATCHLIST_DIR")
        self.root = Path(root or env_root or DEFAULT_ROOT).resolve()
        self.store = store or WatchlistStore(self.root / "watchlist.sqlite3")
        self.fetcher = fetcher or collector.fetch_page
        self.ideas_read = ideas_read
        self.ideas_write = ideas_write
        self.ideas_lock = ideas_lock or nullcontext()
        self.personas_dir = Path(personas_dir) if personas_dir else PROJECT_ROOT / "profiles"
        self.project_root = Path(project_root).resolve() if project_root else PROJECT_ROOT
        self.agent_runner = agent_runner
        self.agent_info = agent_info or (lambda: {})
        if agent_timeout is None:
            raw_timeout = os.environ.get("FOLLVKIT_WATCHLIST_AGENT_TIMEOUT")
            try:
                agent_timeout = float(raw_timeout) if raw_timeout else DEFAULT_AGENT_TIMEOUT
            except ValueError:
                agent_timeout = DEFAULT_AGENT_TIMEOUT
        self.agent_timeout = max(0.05, min(120.0, float(agent_timeout)))

    # ------------------------------------------------------------------
    # 能力 & Skill 发现
    # ------------------------------------------------------------------

    def capabilities(self) -> dict[str, Any]:
        self.store.ensure_schema()
        agent: dict[str, Any] = {}
        try:
            agent = self.agent_info() or {}
        except Exception:  # noqa: BLE001
            agent = {}
        available = bool(agent.get("available") and self.agent_runner)
        skills = skills_mod.discover_watchlist_skills(self.project_root)
        return {
            "engine": {
                "local": {
                    "id": "local-structured",
                    "label": "本地结构化兜底",
                    "model_calls": 0,
                    "note": "零模型、零 Token 消耗；基于已录入的对标公开信息与备注生成结构化报告。",
                },
                "agent": {
                    "available": available,
                    "label": (
                        f"大模型直连 · {agent.get('model')}"
                        if agent.get("mode") == "direct-llm" and agent.get("model")
                        else "AI 模型 / 已配置 Agent（消耗模型用量）"
                    ),
                    "mode": agent.get("mode") or ("agent" if available else "none"),
                    "runtime": agent.get("runtime") or "未提供",
                    "provider": agent.get("provider") or "",
                    "model": agent.get("model") or "未提供",
                    "requires_authorization": True,
                    "note": (
                        agent.get("note")
                        or (
                            "会调用已配置的大模型并产生 Token 消耗，需在弹窗确认后执行。"
                            if available
                            else skill_llm_runner.NO_KEY_GUIDANCE
                        )
                    ),
                },
            },
            "skills": {
                "api": "/api/watchlist/skills",
                "default": skills_mod.DEFAULT_SKILL_NAME,
                "count": len(skills),
            },
            "limits": {
                "maxCompareAccounts": MAX_COMPARE_ACCOUNTS,
                "commentsSupported": False,
            },
            "platforms": list(parser_mod.SUPPORTED_PLATFORMS),
            "storage": {
                "kind": "独立 SQLite（WAL）",
                "path": "_watchlist/watchlist.sqlite3",
            },
        }

    def list_skills(self) -> dict[str, Any]:
        return skills_mod.list_watchlist_skills_payload(self.project_root)

    # ------------------------------------------------------------------
    # 解析与账号管理
    # ------------------------------------------------------------------

    def parse_input(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw = _clean(payload.get("input") or payload.get("url") or payload.get("text"), 4000)
        if not raw:
            raise WatchlistStoreError("请先粘贴账号主页链接或分享文本")
        fetch = bool(payload.get("fetch", True))
        return parser_mod.resolve_account_input(raw, fetch=fetch, fetcher=self.fetcher)

    def _account_public(self, row: dict[str, Any]) -> dict[str, Any]:
        updates = row.get("recent_updates") or []
        metrics = row.get("metrics") or {}
        return {
            "id": row["id"],
            "name": row.get("name") or "",
            "platform": row.get("platform") or "其他",
            "handle": row.get("handle") or "",
            "url": row.get("url") or "",
            "bio": row.get("bio") or "",
            "niche": row.get("niche") or "",
            "tags": row.get("tags") or [],
            "notes": row.get("notes") or "",
            "metrics": metrics,
            "recentUpdates": updates,
            "fetchStatus": row.get("fetch_status") or "manual",
            "fetchNote": row.get("fetch_note") or "",
            "lastRefreshedAt": float(row.get("last_refreshed_at") or 0),
            "createdAt": float(row.get("created_at") or 0),
            "updatedAt": float(row.get("updated_at") or 0),
        }

    def list_accounts(self, *, query: str = "", platform: str = "") -> dict[str, Any]:
        rows = self.store.list_accounts(query=query, platform=platform)
        items = [self._account_public(r) for r in rows]
        return {"items": items, "total": len(items)}

    def get_account(self, account_id: str) -> dict[str, Any]:
        row = self.store.get_account(account_id)
        if not row:
            raise WatchlistNotFound("对标账号不存在")
        return self._account_public(row)

    def create_account(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw_input = _clean(payload.get("input") or payload.get("shareText") or payload.get("share_text"), 4000)
        url_in = _clean(payload.get("url"), 1024)
        should_parse = bool(raw_input or (url_in and not _clean(payload.get("name"), 120)))
        parsed: dict[str, Any] = {}
        if should_parse:
            parsed = parser_mod.resolve_account_input(
                raw_input or url_in,
                fetch=bool(payload.get("fetch", True)),
                fetcher=self.fetcher,
            )

        url = url_in or parsed.get("url") or ""
        platform = parser_mod.normalize_platform(
            _clean(payload.get("platform"), 40) or parsed.get("platform") or parser_mod.detect_platform(url, raw_input)
        ) or "其他"
        handle = _clean(payload.get("handle"), 80) or parsed.get("handle") or parser_mod.extract_handle(url)
        name = _clean(payload.get("name"), 120) or parsed.get("name") or ""
        used_handle_fallback = False
        if not name:
            if handle:
                name = f"{platform}账号 {handle[:24]}"
                used_handle_fallback = True
            elif url:
                raise WatchlistStoreError("未能从链接自动识别账号名称（可能受平台登录限制或仅返回站点通用标题），请手动填写账号名称")
            else:
                raise WatchlistStoreError("请粘贴账号主页链接/分享文本，或填写账号名称")

        # 若已有同 URL 账号，明确拒绝重复并给出可读提示
        if url:
            existing = self.store.find_account_by_url(url)
            if existing:
                raise WatchlistStoreError(f"该主页链接已在对标列表中（{existing.get('name')}）")

        bio = _clean(payload.get("bio"), 1000) or parsed.get("bio") or ""
        niche = _clean(payload.get("niche"), 120)
        notes = _clean(payload.get("notes"), 4000)
        tags = _clean_tags(payload.get("tags"))
        merged_metrics = dict(parsed.get("metrics") or {})
        merged_metrics.update(_clean_metrics(payload.get("metrics")))
        updates = _clean_updates(payload.get("recentUpdates") or payload.get("recent_updates"))

        fetch_status = parsed.get("fetchStatus") or ("manual" if not url else "partial")
        fetch_note = parsed.get("fetchNote") or ""
        if used_handle_fallback:
            if "平台通用标题" in fetch_note:
                fetch_note = "页面仅返回平台通用标题，未能提取真实昵称；已暂用账号 ID 占位，可点击「编辑」改为真实昵称。"
            else:
                fallback_hint = "未提取到真实昵称，已暂用账号 ID 占位，可点击「编辑」改为真实昵称。"
                fetch_note = f"{fetch_note} {fallback_hint}".strip() if fetch_note else fallback_hint
        refreshed = _now() if (url and parsed.get("fetchStatus") in {"ok", "partial"}) else 0.0

        row = self.store.create_account({
            "name": name,
            "platform": platform,
            "handle": handle,
            "url": url,
            "share_text": raw_input,
            "bio": bio,
            "niche": niche,
            "tags": tags,
            "notes": notes,
            "metrics": merged_metrics,
            "recent_updates": updates,
            "fetch_status": fetch_status,
            "fetch_note": fetch_note,
            "last_refreshed_at": refreshed,
        })
        return {"account": self._account_public(row), "parse": parsed or None}

    def update_account(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        existing = self.store.get_account(account_id)
        if not existing:
            raise WatchlistNotFound("对标账号不存在")
        patch: dict[str, Any] = {}
        if "name" in payload:
            name = _clean(payload.get("name"), 120)
            if not name:
                raise WatchlistStoreError("账号名称不能为空")
            patch["name"] = name
        if "platform" in payload:
            patch["platform"] = parser_mod.normalize_platform(_clean(payload.get("platform"), 40)) or "其他"
        if "url" in payload:
            url = _clean(payload.get("url"), 1024)
            patch["url"] = url
            if url and "handle" not in payload and not existing.get("handle"):
                patch["handle"] = parser_mod.extract_handle(url)
        if "handle" in payload:
            patch["handle"] = _clean(payload.get("handle"), 80)
        if "bio" in payload:
            patch["bio"] = _clean(payload.get("bio"), 1000)
        if "niche" in payload:
            patch["niche"] = _clean(payload.get("niche"), 120)
        if "notes" in payload:
            patch["notes"] = _clean(payload.get("notes"), 4000)
        if "tags" in payload:
            patch["tags"] = _clean_tags(payload.get("tags"))
        if "metrics" in payload:
            patch["metrics"] = _clean_metrics(payload.get("metrics"))
        if "recentUpdates" in payload or "recent_updates" in payload:
            patch["recent_updates"] = _clean_updates(
                payload.get("recentUpdates") if "recentUpdates" in payload else payload.get("recent_updates")
            )
        updated = self.store.update_account(account_id, patch)
        return self._account_public(updated)

    def delete_account(self, account_id: str) -> dict[str, Any]:
        deleted = self.store.delete_account(account_id)
        if not deleted:
            raise WatchlistNotFound("对标账号不存在")
        return {"ok": True, "id": account_id}

    def refresh_account(self, account_id: str) -> dict[str, Any]:
        """手动刷新公开主页元信息（绝不绕登录/验证码，不覆盖已有手动备注）。"""
        existing = self.store.get_account(account_id)
        if not existing:
            raise WatchlistNotFound("对标账号不存在")
        url = (existing.get("url") or "").strip()
        if not url:
            updated = self.store.update_account(account_id, {
                "fetch_status": "manual",
                "fetch_note": "该账号未填写主页链接，请通过「记录更新」或「编辑」手动维护公开数据。",
                "last_refreshed_at": _now(),
            })
            return {"account": self._account_public(updated), "refreshed": False, "note": updated["fetch_note"]}

        parsed = parser_mod.resolve_account_input(url, fetch=True, fetcher=self.fetcher)
        patch: dict[str, Any] = {
            "fetch_status": parsed["fetchStatus"],
            "fetch_note": parsed["fetchNote"],
            "last_refreshed_at": _now(),
        }
        if parsed.get("bio") and not (existing.get("bio") or "").strip():
            patch["bio"] = parsed["bio"]
        if parsed.get("metrics"):
            merged = dict(existing.get("metrics") or {})
            merged.update(parsed["metrics"])
            patch["metrics"] = merged
        updated = self.store.update_account(account_id, patch)
        return {
            "account": self._account_public(updated),
            "refreshed": parsed["fetchStatus"] == "ok",
            "note": parsed["fetchNote"],
        }

    def add_account_update(self, account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """手动登记一条对标账号的最近更新内容/公开数据（不做评论区）。"""
        existing = self.store.get_account(account_id)
        if not existing:
            raise WatchlistNotFound("对标账号不存在")
        title = _clean(payload.get("title"), 200)
        summary = _clean(payload.get("summary"), 600)
        if not title and not summary:
            raise WatchlistStoreError("请填写更新标题或要点说明")
        entry = {
            "id": f"upd_{uuid.uuid4().hex[:10]}",
            "title": title or summary[:60],
            "summary": summary,
            "publishedAt": _clean(payload.get("publishedAt") or payload.get("published_at"), 40),
            "metricsText": _clean(payload.get("metricsText") or payload.get("metrics_text"), 120),
            "url": _clean(payload.get("url"), 1024),
            "recordedAt": _now(),
        }
        current = list(existing.get("recent_updates") or [])
        next_updates = [entry, *current][:30]
        metrics = dict(existing.get("metrics") or {})
        metrics["last_post_title"] = entry["title"][:120]
        if entry["publishedAt"]:
            metrics["last_post_at"] = entry["publishedAt"]
        updated = self.store.update_account(account_id, {
            "recent_updates": next_updates,
            "metrics": metrics,
        })
        return {"account": self._account_public(updated), "update": entry}

    # ------------------------------------------------------------------
    # 可插拔 Skill 深度分析（单账号 / 1–5 账号对比）
    # ------------------------------------------------------------------

    def _resolve_accounts(self, account_ids: list[str]) -> list[dict[str, Any]]:
        dedup: list[str] = []
        for raw in account_ids or []:
            aid = str(raw).strip()
            if aid and aid not in dedup:
                dedup.append(aid)
        if not dedup:
            raise WatchlistStoreError("请至少选择 1 个对标账号")
        if len(dedup) > MAX_COMPARE_ACCOUNTS:
            raise WatchlistStoreError(f"单次对比分析最多支持 {MAX_COMPARE_ACCOUNTS} 个对标账号")
        accounts = self.store.get_accounts_by_ids(dedup)
        if len(accounts) != len(dedup):
            raise WatchlistNotFound("所选对标账号中存在已删除或无效的账号，请刷新列表后重试")
        return accounts

    def _resolve_skill(self, skill_name: str) -> dict[str, Any]:
        wanted = (skill_name or "").strip()
        if wanted:
            record = skills_mod.find_watchlist_skill(wanted, self.project_root)
            if not record:
                raise WatchlistStoreError(f"所选对标分析 Skill「{wanted}」不存在、未启用或不带对标/竞品标记")
            return record
        default = skills_mod.find_watchlist_skill(skills_mod.DEFAULT_SKILL_NAME, self.project_root)
        if default:
            return default
        available = skills_mod.discover_watchlist_skills(self.project_root)
        if len(available) == 1:
            return available[0]
        raise WatchlistStoreError("当前没有可用的对标分析 Skill，请前往技能库启用或导入")

    def _build_prompt(
        self,
        accounts: list[dict[str, Any]],
        skill_record: dict[str, Any],
        *,
        persona: str = "",
        focus: str = "",
    ) -> str:
        instructions = skills_mod.load_skill_instructions(skill_record, self.project_root)
        mode_label = "单账号深度分析" if len(accounts) == 1 else f"多账号对比分析（{len(accounts)} 个）"
        account_blocks: list[str] = []
        for idx, acc in enumerate(accounts, start=1):
            metrics = acc.get("metrics") or {}
            metrics_parts = []
            for key, label in (
                ("followers", "粉丝"),
                ("works_count", "作品数"),
                ("likes_total", "获赞"),
                ("avg_interactions", "常规互动"),
                ("update_freq", "更新节奏"),
                ("last_post_title", "最近更新"),
                ("last_post_at", "最近更新时间"),
            ):
                if metrics.get(key):
                    metrics_parts.append(f"{label}：{metrics[key]}")
            updates = acc.get("recent_updates") or []
            update_lines = [
                f"  - {u.get('title')}"
                + (f"（{u.get('publishedAt')}）" if u.get("publishedAt") else "")
                + (f" · {u.get('metricsText')}" if u.get("metricsText") else "")
                + (f"：{u.get('summary')}" if u.get("summary") else "")
                for u in updates[:6]
            ]
            lines = [
                f"### 账号 {idx}：{acc.get('name')}（{acc.get('platform') or '其他'}）",
                f"- 主页链接：{acc.get('url') or '未填写'}",
                f"- 赛道/标签：{acc.get('niche') or '未填写'}"
                + (f" / {', '.join(acc.get('tags') or [])}" if acc.get("tags") else ""),
                f"- 公开简介：{acc.get('bio') or '无公开数据'}",
                f"- 公开数据：{' · '.join(metrics_parts) if metrics_parts else '无公开数据'}",
                f"- 人工观察备注：{acc.get('notes') or '无'}",
            ]
            if update_lines:
                lines.append("- 最近更新记录：\n" + "\n".join(update_lines))
            account_blocks.append("\n".join(lines))

        persona_text = _read_persona_summary(self.personas_dir, persona)
        return (
            f"请执行对标账号分析 Skill「{skill_record.get('displayName') or skill_record['name']}」"
            f"（{skill_record.get('name')}）。\n"
            f"分析模式：{mode_label}\n"
            f"用户关注重点：{focus or '账号定位、选题与格式规律、差异化切入机会、可执行行动建议与候选题'}\n"
            f"我的账号画像：{persona or '未选择画像'}\n\n"
            f"【Skill 指令】\n{instructions or '请围绕账号定位、内容结构、更新节奏、差异化机会与行动建议输出分析。'}\n\n"
            f"【对标账号资料（共 {len(accounts)} 个，仅含公开资料与人工记录，不含评论区）】\n"
            + "\n\n".join(account_blocks)
            + f"\n\n【我的账号画像背景】\n{persona_text or '（未提供账号画像，按通用模式分析）'}\n\n"
            "【输出要求】\n"
            "1. 严格基于以上资料，拿不到的数据（播放/完播/后台转化/未提供的粉丝数等）如实标注「无公开数据」，禁止编造精确数值。\n"
            "2. 可直接返回结构化 Markdown（使用 ## 分节），或返回通用 JSON："
            '{"title":"...","summary":"...","sections":[{"title":"...","markdown":"..."}],'
            '"ideas":[{"title":"可直接写进选题库的候选题标题","angle":"切入角度","audience":"目标受众","risk":"风险提示"}],'
            '"missing":[]}。\n'
            "3. 请务必给出 2–4 条可落地的差异化候选题，方便用户一键送入选题库。\n"
        )

    def preview_analysis(self, payload: dict[str, Any]) -> dict[str, Any]:
        accounts = self._resolve_accounts(payload.get("accountIds") or payload.get("account_ids") or [])
        skill = self._resolve_skill(_clean(payload.get("skill") or payload.get("skillName"), 120))
        persona = _clean(payload.get("persona"), 120)
        focus = _clean(payload.get("focus"), 800)
        engine = "agent" if payload.get("engine") == "agent" else "local"
        prompt = self._build_prompt(accounts, skill, persona=persona, focus=focus)
        estimate = _token_estimate(len(prompt), len(accounts), engine)
        caps = self.capabilities()
        return {
            "mode": "single" if len(accounts) == 1 else "compare",
            "accountCount": len(accounts),
            "accounts": [{"id": a["id"], "name": a["name"], "platform": a["platform"]} for a in accounts],
            "skill": skill,
            "engine": engine,
            "agent": caps["engine"]["agent"],
            "promptChars": len(prompt),
            "estimate": estimate,
        }

    def _build_local_analysis(
        self,
        accounts: list[dict[str, Any]],
        skill_record: dict[str, Any],
        *,
        persona: str = "",
        focus: str = "",
        fallback_notice: str = "",
    ) -> dict[str, Any]:
        """无 Agent 或用户选本地兜底时，生成诚实、结构化的本地对标分析（绝不编造数据）。"""
        is_compare = len(accounts) > 1
        names = [a.get("name") or "未命名账号" for a in accounts]
        platforms = sorted({a.get("platform") or "其他" for a in accounts})
        title = (
            f"{names[0]} · 对标账号分析"
            if not is_compare
            else f"{' vs '.join(names[:3])}{' 等' if len(names) > 3 else ''} · 对标对比分析"
        )

        missing_items: list[str] = []
        if all(not (a.get("bio") or "").strip() for a in accounts):
            missing_items.append("账号公开简介")
        if all(not (a.get("metrics") or {}) for a in accounts):
            missing_items.append("公开粉丝/作品数据")
        if all(not (a.get("recent_updates") or []) for a in accounts):
            missing_items.append("最近更新样本")
        if not persona:
            missing_items.append("自身账号画像（可选）")

        # 1) 账号画像卡 / 对比总览
        profile_lines: list[str] = []
        if is_compare:
            profile_lines.append("| 账号 | 平台 | 粉丝/公开数据 | 定位/赛道 | 最近更新 |")
            profile_lines.append("| --- | --- | --- | --- | --- |")
            for acc in accounts:
                m = acc.get("metrics") or {}
                metric_brief = " / ".join(
                    v for v in (
                        f"粉丝 {m['followers']}" if m.get("followers") else "",
                        f"作品 {m['works_count']}" if m.get("works_count") else "",
                        f"获赞 {m['likes_total']}" if m.get("likes_total") else "",
                    ) if v
                ) or "无公开数据"
                niche_text = acc.get("niche") or "、".join(acc.get("tags") or []) or "待补充"
                updates = acc.get("recent_updates") or []
                latest = updates[0]["title"] if updates else (m.get("last_post_title") or "暂未记录")
                profile_lines.append(
                    f"| {acc.get('name')} | {acc.get('platform') or '其他'} | {metric_brief} | {niche_text} | {latest[:40]} |"
                )
        else:
            acc = accounts[0]
            m = acc.get("metrics") or {}
            profile_lines.extend([
                f"- **账号名称**：{acc.get('name')}（{acc.get('platform') or '其他'}）",
                f"- **主页链接**：{acc.get('url') or '未填写'}",
                f"- **公开简介**：{acc.get('bio') or '无公开数据（可点击账号编辑补充）'}",
                f"- **赛道与标签**：{acc.get('niche') or '待补充'}"
                + (f"（标签：{'、'.join(acc.get('tags') or [])}）" if acc.get("tags") else ""),
                f"- **公开数据**："
                + (
                    " · ".join(
                        v for v in (
                            f"粉丝 {m['followers']}" if m.get("followers") else "",
                            f"作品 {m['works_count']}" if m.get("works_count") else "",
                            f"获赞 {m['likes_total']}" if m.get("likes_total") else "",
                            f"更新节奏 {m['update_freq']}" if m.get("update_freq") else "",
                        ) if v
                    ) or "无公开数据（后台播放/完播等数据平台不公开）"
                ),
            ])
            if acc.get("notes"):
                profile_lines.append(f"- **人工观察备注**：{acc['notes']}")

        # 2) 内容与更新节奏观察
        rhythm_lines: list[str] = []
        for acc in accounts:
            updates = acc.get("recent_updates") or []
            if updates:
                rhythm_lines.append(f"### {acc.get('name')} 最近记录（{len(updates)} 条）")
                for upd in updates[:5]:
                    meta = " · ".join(x for x in (upd.get("publishedAt"), upd.get("metricsText")) if x)
                    line = f"- **{upd.get('title')}**" + (f"（{meta}）" if meta else "")
                    if upd.get("summary"):
                        line += f"：{upd['summary']}"
                    rhythm_lines.append(line)
            else:
                rhythm_lines.append(
                    f"- **{acc.get('name')}**：暂未记录近期更新内容；建议在列表点击「记录更新」补 3–5 条代表作标题，便于后续提炼爆款规律。"
                )

        # 3) 差异化机会与切入建议
        diff_lines = [
            f"- **平台分布**：当前覆盖 {'、'.join(platforms)}"
            + ("，可优先观察同平台内容结构差异，并测试跨平台改编机会。" if len(platforms) == 1 else "，可对比同一选题在不同平台的表达形式差异。"),
            f"- **关注重点**：{focus or '账号定位、选题结构与差异化机会'}。",
        ]
        if persona:
            diff_lines.append(f"- **结合你的画像（{persona}）**：优先挑选与你自身人设互补的切入角度，避免同质化跟风。")
        else:
            diff_lines.append("- **画像提示**：本次未关联账号画像；在「画像」页配置后可自动生成「你 vs 对标」的精准差异建议。")

        # 4) 下一步可执行动作
        action_lines = [
            "1. **速赢（本周）**：挑选下方 1–2 条候选题直接送入选题库，做一个低成本对照测试。",
            "2. **补齐样本**：为每个对标账号补充 3 条代表作标题与公开互动特征，再调用 AI 深度分析以提炼标题公式与 SWOT。",
            "3. **持续跟踪**：每周手动刷新一次公开简介/数据或登记代表作更新，不做低效全量搬运。",
        ]

        sections = [
            {
                "id": "account-profiles",
                "title": "对标账号对比总览" if is_compare else "对标账号画像卡",
                "markdown": "\n".join(profile_lines),
            },
            {
                "id": "content-rhythm",
                "title": "最近更新与公开数据观察",
                "markdown": "\n".join(rhythm_lines),
            },
            {
                "id": "differentiation",
                "title": "差异化机会与切入方向",
                "markdown": "\n".join(diff_lines),
            },
            {
                "id": "action-plan",
                "title": "下一步行动建议",
                "markdown": "\n".join(action_lines),
            },
        ]

        # 生成可直接送入选题库的候选题
        ideas: list[dict[str, Any]] = []
        primary = accounts[0]
        primary_topic = primary.get("niche") or (primary.get("tags") or [""])[0] or primary.get("name")
        if is_compare:
            ideas.append({
                "id": f"wi_{uuid.uuid4().hex[:8]}",
                "title": f"拆解「{' / '.join(names[:2])}」同赛道不同打法：新手最容易抄作业的 3 个动作",
                "angle": f"横向对比 {len(accounts)} 个对标账号的定位与内容结构，提炼可复用方法",
                "audience": f"关注 {primary_topic} 方向的创作者与目标受众",
                "risk": "避免点名踩踏，聚焦公开方法论与实操对比",
                "sourceQuote": f"对比账号：{'、'.join(names)}",
                "evidence": [],
            })
        ideas.append({
            "id": f"wi_{uuid.uuid4().hex[:8]}",
            "title": f"围绕「{primary_topic}」做一个更轻、更聚焦细分场景的实操清单",
            "angle": f"对标 {primary.get('name')}（{primary.get('platform') or '社媒'}），用更具体的一线案例做差异化切入",
            "audience": f"{primary_topic} 相关需求人群",
            "risk": "需补充真实体验细节，避免空泛总结",
            "sourceQuote": (primary.get("bio") or primary.get("notes") or primary.get("name") or "")[:120],
            "evidence": [],
        })
        first_update = next(
            ((acc, (acc.get("recent_updates") or [])[0]) for acc in accounts if acc.get("recent_updates")),
            None,
        )
        if first_update:
            u_acc, upd = first_update
            ideas.append({
                "id": f"wi_{uuid.uuid4().hex[:8]}",
                "title": f"同题异解：从「{upd['title'][:28]}」延伸一个反常识/避坑视角",
                "angle": f"借鉴 {u_acc.get('name')} 近期更新主题，改用清单或踩坑复盘结构",
                "audience": f"{u_acc.get('platform') or '目标平台'} 活跃用户",
                "risk": "保持原创表达，不照搬原文结构与金句",
                "sourceQuote": upd["title"][:120],
                "evidence": [],
            })

        summary = (
            f"已完成 {len(accounts)} 个对标账号（{'、'.join(names[:3])}{' 等' if len(names) > 3 else ''}）的本地结构化梳理，"
            f"覆盖 {'、'.join(platforms)}，并生成 {len(ideas)} 条可一键送入选题库的候选题。"
        )
        markdown_parts = [f"# {title}", "", f"> {summary}", ""]
        for sec in sections:
            markdown_parts.append(f"## {sec['title']}\n\n{sec['markdown']}\n")
        full_markdown = "\n".join(markdown_parts).strip()

        return {
            "version": result_mod.RESULT_VERSION,
            "kind": "local-structured",
            "available": True,
            "title": title,
            "summary": summary,
            "markdown": full_markdown,
            "sections": sections,
            "extras": {
                "ideas": ideas,
                "sources": [],
            },
            "missing": missing_items,
            "missingText": "",
            "rawFormat": "local-structured",
            "sourceSkill": {
                "name": skill_record.get("name"),
                "displayName": skill_record.get("displayName") or skill_record.get("name"),
                "origin": skill_record.get("origin") or "builtin",
                "isDefault": bool(skill_record.get("isDefault")),
            },
            "engine": {"id": "local-structured", "callsModel": False},
            "fallbackNotice": fallback_notice
            or "当前使用本地结构化分析兜底（未调用大模型，零 Token 消耗）；请先在设置中配置大模型 API Key（无需安装 OpenClaw）即可运行完整 AI 深度分析。",
        }

    def _invoke_agent_with_timeout(
        self,
        prompt: str,
        *,
        session_id: str,
        usage_context: dict[str, Any],
    ) -> str:
        """在守护线程中执行外部 Agent 调用并施加强超时，超时立即返回，避免永久挂死。"""
        if self.agent_runner is None:
            raise RuntimeError("未配置可用的 Agent 执行器")
        done = threading.Event()
        box: dict[str, Any] = {}

        def _worker() -> None:
            try:
                box["value"] = self.agent_runner(
                    prompt,
                    session_id=session_id,
                    usage_context=usage_context,
                )
            except BaseException as exc:  # noqa: BLE001
                box["error"] = exc
            finally:
                done.set()

        thread = threading.Thread(target=_worker, name="watchlist-agent", daemon=True)
        thread.start()
        if not done.wait(timeout=self.agent_timeout):
            raise TimeoutError(f"Agent 分析超时（超过 {self.agent_timeout:g} 秒未响应）")
        if "error" in box:
            raise box["error"]
        raw = str(box.get("value") or "").strip()
        if not raw:
            raise RuntimeError("Agent 返回为空")
        if any(raw.startswith(prefix) for prefix in _AGENT_ERROR_PREFIXES):
            raise RuntimeError(raw[:240])
        return raw

    def run_analysis(self, payload: dict[str, Any]) -> dict[str, Any]:
        accounts = self._resolve_accounts(payload.get("accountIds") or payload.get("account_ids") or [])
        skill = self._resolve_skill(_clean(payload.get("skill") or payload.get("skillName"), 120))
        persona = _clean(payload.get("persona"), 120)
        focus = _clean(payload.get("focus"), 800)
        requested_engine = "agent" if payload.get("engine") == "agent" else "local"
        authorize_external = bool(payload.get("authorizeExternal") or payload.get("authorize_external"))

        caps = self.capabilities()
        agent_meta = caps["engine"]["agent"]
        agent_available = bool(agent_meta.get("available"))
        requires_agent = bool(skill.get("requiresAgent"))

        prompt = self._build_prompt(accounts, skill, persona=persona, focus=focus)
        actual_engine = requested_engine
        fallback_used = False
        fallback_notice = ""
        result_obj: dict[str, Any]

        if requested_engine == "agent":
            if not authorize_external:
                raise WatchlistStoreError("调用 AI 模型分析前需在弹窗中明确确认（authorizeExternal=true）")
            if not agent_available:
                if requires_agent:
                    raise WatchlistStoreError(
                        f"请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），"
                        f"无法执行受管 Skill「{skill.get('displayName') or skill['name']}」；"
                        "也可改选内置默认「竞品分析」执行本地结构化分析兜底。"
                    )
                actual_engine = "local"
                fallback_used = True
                fallback_notice = (
                    f"请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时：{agent_meta.get('runtime') or '未配置'}），"
                    "已自动降级为本地结构化分析兜底（零模型、零 Token 消耗）；配置 API Key 后可重跑完整 AI 深度分析。"
                )
                result_obj = self._build_local_analysis(
                    accounts, skill, persona=persona, focus=focus, fallback_notice=fallback_notice
                )
            else:
                try:
                    raw_output = self._invoke_agent_with_timeout(
                        prompt,
                        session_id=f"watchlist-{uuid.uuid4().hex[:10]}",
                        usage_context={
                            "operation": "watchlist_analysis",
                            "skill": skill["name"],
                            "source_kind": "watchlist",
                            "account_count": len(accounts),
                        },
                    )
                    normalized = result_mod.normalize_skill_output(
                        raw_output,
                        work={
                            "title": (
                                f"{accounts[0]['name']} · 对标账号分析"
                                if len(accounts) == 1
                                else f"{len(accounts)} 个对标账号对比分析"
                            ),
                        },
                        skill={
                            "name": skill["name"],
                            "displayName": skill.get("displayName") or skill["name"],
                            "origin": skill.get("origin") or "builtin",
                            "isDefault": bool(skill.get("isDefault")),
                        },
                    )
                    normalized["engine"] = {
                        "id": agent_meta.get("mode") or "agent",
                        "runtime": agent_meta.get("runtime") or "agent",
                        "provider": agent_meta.get("provider") or "",
                        "model": agent_meta.get("model") or "未提供",
                        "callsModel": True,
                    }
                    result_obj = normalized
                except Exception as exc:  # noqa: BLE001
                    if requires_agent:
                        raise WatchlistStoreError(f"AI 模型执行 Skill 失败：{exc}") from exc
                    actual_engine = "local"
                    fallback_used = True
                    fallback_notice = (
                        f"AI 模型调用失败或超时（{str(exc)[:160]}），已快速降级为本地结构化分析兜底（零 Token 消耗）；"
                        "请检查大模型 API Key / 网络状态后点击「重跑」。"
                    )
                    result_obj = self._build_local_analysis(
                        accounts, skill, persona=persona, focus=focus, fallback_notice=fallback_notice
                    )
        else:
            if requires_agent:
                raise WatchlistStoreError(
                    f"Skill「{skill.get('displayName') or skill['name']}」来自受管目录，需要 AI 运行时执行；"
                    "请切换到 AI 分析，或改用内置默认「竞品分析」进行本地结构化分析。"
                )
            fallback_used = not agent_available
            fallback_notice = (
                "请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），已使用本地结构化分析兜底（零模型、零 Token 消耗）。"
                if not agent_available
                else "本次选择了本地结构化分析（零模型、零 Token 消耗，不外发账号资料）。"
            )
            result_obj = self._build_local_analysis(
                accounts, skill, persona=persona, focus=focus, fallback_notice=fallback_notice
            )

        estimate = _token_estimate(len(prompt), len(accounts), actual_engine)
        row = self.store.create_analysis({
            "account_ids": [a["id"] for a in accounts],
            "account_names": [a["name"] for a in accounts],
            "mode": "single" if len(accounts) == 1 else "compare",
            "skill_name": skill["name"],
            "skill_display_name": skill.get("displayName") or skill["name"],
            "engine": actual_engine,
            "runtime": agent_meta.get("runtime") or "" if actual_engine == "agent" else "local-structured",
            "model": agent_meta.get("model") or "" if actual_engine == "agent" else "none",
            "persona": persona,
            "focus": focus,
            "status": "done",
            "fallback_used": fallback_used,
            "fallback_notice": fallback_notice,
            "error": "",
            "result": result_obj,
            "markdown": str(result_obj.get("markdown") or ""),
            "prompt_chars": len(prompt),
            "token_estimate": estimate,
            "exported_ideas": [],
        })
        return self._analysis_public(row)

    def _analysis_public(self, row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": row["id"],
            "accountIds": row.get("account_ids") or [],
            "accountNames": row.get("account_names") or [],
            "mode": row.get("mode") or "single",
            "skillName": row.get("skill_name") or "",
            "skillDisplayName": row.get("skill_display_name") or row.get("skill_name") or "",
            "engine": row.get("engine") or "local",
            "runtime": row.get("runtime") or "",
            "model": row.get("model") or "",
            "persona": row.get("persona") or "",
            "focus": row.get("focus") or "",
            "status": row.get("status") or "done",
            "fallbackUsed": bool(row.get("fallback_used")),
            "fallbackNotice": row.get("fallback_notice") or "",
            "error": row.get("error") or "",
            "result": row.get("result") or {},
            "markdown": row.get("markdown") or "",
            "promptChars": int(row.get("prompt_chars") or 0),
            "tokenEstimate": row.get("token_estimate") or {},
            "exportedIdeas": row.get("exported_ideas") or [],
            "createdAt": float(row.get("created_at") or 0),
            "updatedAt": float(row.get("updated_at") or 0),
        }

    def list_analyses(self, *, account_id: str = "", limit: int = 30) -> dict[str, Any]:
        rows = self.store.list_analyses(account_id=account_id, limit=limit)
        items = [self._analysis_public(r) for r in rows]
        return {"items": items, "total": len(items)}

    def get_analysis(self, analysis_id: str) -> dict[str, Any]:
        row = self.store.get_analysis(analysis_id)
        if not row:
            raise WatchlistNotFound("分析记录不存在")
        return self._analysis_public(row)

    def delete_analysis(self, analysis_id: str) -> dict[str, Any]:
        deleted = self.store.delete_analysis(analysis_id)
        if not deleted:
            raise WatchlistNotFound("分析记录不存在")
        return {"ok": True, "id": analysis_id}

    # ------------------------------------------------------------------
    # 一键送入选题库（幂等）
    # ------------------------------------------------------------------

    def export_idea(self, analysis_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        row = self.store.get_analysis(analysis_id)
        if not row:
            raise WatchlistNotFound("分析记录不存在")
        if self.ideas_read is None or self.ideas_write is None:
            raise WatchlistStoreError("当前运行环境没有接通选题库")

        result_obj = row.get("result") or {}
        result_ideas = ((result_obj.get("extras") or {}).get("ideas") or [])
        idea_key = _clean(payload.get("idea_id") or payload.get("ideaId") or payload.get("id"), 80)
        matched = next((it for it in result_ideas if str(it.get("id") or "") == idea_key), None) if idea_key else None

        names_label = "、".join((row.get("account_names") or [])[:3]) or "对标账号"
        title = _clean(
            payload.get("title")
            or (matched or {}).get("title")
            or f"对标「{names_label}」衍生选题",
            200,
        )
        note_parts = []
        if matched:
            if matched.get("angle"):
                note_parts.append(f"切入角度：{matched['angle']}")
            if matched.get("audience"):
                note_parts.append(f"目标受众：{matched['audience']}")
            if matched.get("risk"):
                note_parts.append(f"风险提示：{matched['risk']}")
            if matched.get("sourceQuote"):
                note_parts.append(f"参考来源：{matched['sourceQuote']}")
        if payload.get("note"):
            note_parts.append(_clean(payload.get("note"), 1000))
        if not note_parts:
            summary = _clean(result_obj.get("summary") or row.get("markdown"), 600)
            if summary:
                note_parts.append(summary)
        note_parts.append(f"来源：对标账号分析（{row.get('skill_display_name') or row.get('skill_name')} · {names_label}）")
        note = "\n".join(note_parts)[:4000]

        source_key = f"watchlist:{analysis_id}:{idea_key or 'summary'}"
        first_account_url = ""
        acc_ids = row.get("account_ids") or []
        if acc_ids:
            first_acc = self.store.get_account(acc_ids[0])
            if first_acc:
                first_account_url = first_acc.get("url") or ""

        already = False
        with self.ideas_lock:
            ideas = self.ideas_read()
            existing = next((it for it in ideas if it.get("source_key") == source_key), None)
            if existing:
                idea_id = str(existing.get("id") or "")
                already = True
            else:
                now = int(time.time())
                pending = [i for i in ideas if i.get("status") == "pending"]
                idea_id = uuid.uuid4().hex[:12]
                idea = {
                    "id": idea_id,
                    "title": title,
                    "note": note,
                    "source": "对标账号",
                    "source_url": first_account_url,
                    "status": "pending",
                    "created": now,
                    "updated": now,
                    "position": min((float(i.get("position") or 0) for i in pending), default=0.0) - 1.0,
                    "scheduled": "",
                    "schedule_id": "",
                    "source_key": source_key,
                    "project_id": "",
                    "series_id": "",
                    "revision": 1,
                }
                ideas.append(idea)
                self.ideas_write(ideas)

        exported = list(row.get("exported_ideas") or [])
        key_token = idea_key or "summary"
        if not any(item.get("ideaKey") == key_token for item in exported):
            exported.append({
                "ideaKey": key_token,
                "ideaId": idea_id,
                "title": title,
                "exportedAt": _now(),
            })
            self.store.update_analysis(analysis_id, {"exported_ideas": exported})

        return {
            "ok": True,
            "already": already,
            "ideaId": idea_id,
            "ideaKey": key_token,
            "title": title,
            "openHref": "#/ideas",
            "message": "该候选题之前已送入选题库" if already else "已送入选题库",
        }
