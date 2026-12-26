"""实验台业务服务：把存储、采集、分析与成果流转串起来。

这一层不依赖 FastAPI，方便用 pytest 直接构造隔离环境（临时目录 + 注入 fetcher）。
旧拆解接口 / 存储不在这里出现。
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from urllib.parse import urlsplit
from typing import Any, Callable

from follvkit import skill_llm_runner
from . import analysis, cards, collector, media, result as result_mod, skills as skills_mod
from .constants import (
    DEFAULT_PLAN_ID, DIMENSION_MAP, DIMENSION_IDS, DIMENSIONS, KIND_LABELS, MAX_TOPICS,
    PLAN_PRESETS, RUN_STATES, SOURCE_LABELS, STATUS_LABELS, dimension, ordered,
)
from .store import NotFound, RevisionConflict, StudioStore, StudioStoreError

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ROOT = PROJECT_ROOT / "outputs" / "_breakdown_studio"

RUN_STATUS_LABELS = {
    "queued": "排队中",
    "running": "分析中",
    "success": "已完成",
    "partial": "部分成功",
    "failed": "执行失败",
    "cancelled": "已取消",
    "interrupted": "已中断",
}

ITEM_STATUS_LABELS = {
    "queued": "排队中",
    "running": "分析中",
    "done": "完成",
    "failed": "失败",
    "blocked": "缺材料",
    "cancelled": "已取消",
    "skipped": "跳过",
}

TARGET_SUPPORT = {
    "ideas": {"label": "选题库", "delivered": True, "note": "真实写入 outputs/_ideas.json"},
    "templates": {"label": "模板库", "delivered": False,
                  "note": "模板库页面仍是占位，先进入待转存清单"},
    "watchlist": {"label": "对标账号", "delivered": False,
                  "note": "对标账号页面仍是框架预览，先进入待转存清单"},
    "media": {"label": "媒体库", "delivered": False,
              "note": "媒体库以内容项目为索引，未提供单文件写入接口，先进入待转存清单"},
    "review_notes": {"label": "复盘笔记", "delivered": False,
                     "note": "复盘笔记页面仍是占位，先进入待转存清单"},
}

# RI-024：已下线目标的只读标签，仅用于兼容展示旧历史转存记录，不可用于新转存。
LEGACY_TARGET_LABELS = {
    "audience_questions": "受众问题（已下线）",
}

CORE_KINDS = ("title", "body", "cover", "image", "video", "comments", "metrics", "persona")

SPECIAL_ITEM_LABELS = {
    "skill": "Skill 执行",
}


def _now() -> float:
    return time.time()


def _clean(text: Any, limit: int = 200_000) -> str:
    return str(text or "")[:limit]


def _scrub(text: str) -> str:
    text = re.sub(r"(sk-[A-Za-z0-9_-]{8,})", "sk-***", text)
    text = re.sub(r"(?i)(cookie|authorization|token)\s*[:=]\s*\S+", r"\1=***", text)
    text = re.sub(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "***@***", text)
    return text


def _sha(text: str) -> str:
    import hashlib
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16]


def _note_key(url: str) -> str:
    try:
        u = urlsplit(url)
        if u.hostname in {"www.xiaohongshu.com", "xiaohongshu.com"}:
            match = re.fullmatch(r"/(?:explore|discovery/item|search_result)/([a-fA-F0-9]{24})/?", u.path)
            if match:
                return "xhs:" + match[1].lower()
    except ValueError:
        pass
    return url.strip()


def _token_estimate(prompt_chars: int, ready_count: int, engine: str,
                    calls: int | None = None) -> dict:
    """粗估阶段 B 的 Token 消耗；本地规则固定为 0，不假装会调模型。"""
    if engine != "agent":
        return {
            "engine": "local",
            "callsModel": False,
            "inputTokens": 0,
            "outputTokens": 0,
            "totalTokens": 0,
            "note": "本地规则分析不调用模型，不产生 Token 消耗。",
        }
    call_count = max(1, int(calls if calls is not None else (ready_count or 1)))
    input_per_call = max(1, int(prompt_chars * 0.75) + 250)
    input_tokens = input_per_call * call_count
    output_tokens = 500 * call_count
    return {
        "engine": "agent",
        "callsModel": True,
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "totalTokens": input_tokens + output_tokens,
        "note": (
            "按材料字数与调用次数粗估；实际以运行时模型账单为准，若触发格式修复会多一次调用。"
        ),
    }


class StudioService:
    _note_lock = threading.RLock()

    def _find_note(self, url):
        key = _note_key(url)
        return next((row["id"] for row in self.store.work_links()
                     if _note_key(row["url"]) == key), None)

    def __init__(
        self,
        *,
        root: str | Path | None = None,
        store: StudioStore | None = None,
        fetcher: Callable[..., collector.PageResult] | None = None,
        ideas_read: Callable[[], list[dict]] | None = None,
        ideas_write: Callable[[list[dict]], None] | None = None,
        ideas_lock: Any = None,
        personas_dir: str | Path | None = None,
        agent_runner: Callable[..., str] | None = None,
        agent_info: Callable[[], dict] | None = None,
        synchronous: bool = False,
        project_root: str | Path | None = None,
    ) -> None:
        env_root = os.environ.get("FOLLVKIT_BREAKDOWN_STUDIO_DIR")
        self.root = Path(root or env_root or DEFAULT_ROOT).resolve()
        self.store = store or StudioStore(self.root / "studio.sqlite3")
        self.assets_dir = self.root / "assets"
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        self.fetcher = fetcher or collector.fetch_page
        self.ideas_read = ideas_read
        self.ideas_write = ideas_write
        self.ideas_lock = ideas_lock or nullcontext()
        self.personas_dir = Path(personas_dir) if personas_dir else PROJECT_ROOT / "profiles"
        self.project_root = Path(project_root).resolve() if project_root else PROJECT_ROOT
        self.agent_runner = agent_runner
        self.agent_info = agent_info or (lambda: {})
        self.synchronous = synchronous
        self._threads: dict[str, threading.Thread] = {}
        self._thread_lock = threading.Lock()
        self._seeded = False
        self._orphans_checked = False

    # ------------------------------------------------------------------
    # 初始化 / 能力
    # ------------------------------------------------------------------

    def ensure_ready(self) -> None:
        self.store.ensure_schema()
        if not self._seeded:
            self.store.seed_system_plans(PLAN_PRESETS)
            self._seeded = True
        if not self._orphans_checked:
            self._orphans_checked = True
            try:
                self.store.mark_orphans_interrupted()
            except Exception:  # noqa: BLE001 —— 启动清理失败不阻塞页面
                pass

    def capabilities(self) -> dict:
        self.ensure_ready()
        agent = {}
        try:
            agent = self.agent_info() or {}
        except Exception:  # noqa: BLE001
            agent = {}
        return {
            "engine": {
                "local": {
                    "id": "local-rule",
                    "label": "本地规则分析器",
                    "version": "1.0.0",
                    "model_calls": 0,
                    "note": "可复现、不联网；每条发现绑定材料证据。不是大模型生成。",
                },
                "agent": {
                    "available": bool(agent.get("available") and self.agent_runner),
                    "label": (
                        f"大模型直连 · {agent.get('model')}"
                        if agent.get("mode") == "direct-llm" and agent.get("model")
                        else "AI 模型 / 已配置 Agent（消耗模型用量）"
                    ),
                    "mode": agent.get("mode") or ("agent" if agent.get("available") else "none"),
                    "runtime": agent.get("runtime") or "未提供",
                    "provider": agent.get("provider") or "",
                    "model": agent.get("model") or "未提供",
                    "requires_authorization": True,
                    "note": (agent.get("note") or
                             "请先在设置中配置大模型 API Key（无需安装 OpenClaw）；未授权时后端拒绝调用。"),
                },
            },
            "media": media.capabilities(),
            "breakdownSkills": {
                "api": "/api/breakdown-studio/skills",
                "default": skills_mod.DEFAULT_SKILL_NAME,
                "count": len(skills_mod.discover_breakdown_skills(self.project_root)),
            },
            "targets": TARGET_SUPPORT,
            "limits": {
                "max_input_chars": 200_000,
                "max_images": 40,
                "max_topics": MAX_TOPICS,
                "max_network_attempts": collector.MAX_ATTEMPTS,
                "collect_timeout_seconds": collector.TIMEOUT,
                "max_page_bytes": collector.MAX_BYTES,
            },
            "debug": {
                "enabled": True,
                "note": "「故障演练」只在本地验收使用，运行记录会标注 debug_failure。",
            },
            "storage": {
                "kind": "独立 SQLite（WAL）",
                "isolated": True,
                "path": "_breakdown_studio/studio.sqlite3",
                "legacy_untouched": "/api/breakdowns/lab 与 outputs/_breakdowns_lab.json",
                "legacy_readonly": "旧版拆解记录只读兼容：可查看、删除、送入选题库；不再新建或重跑旧式拆解",
            },
            "sample": {
                "key": "xhs-login-wall",
                "title": "我感觉营养挺均衡的呀……",
                "note": "本地固定响应：分享文本给出标题，页面结构与登录页一致，正文不可读。",
            },
        }

    # ------------------------------------------------------------------
    # 爆款拆解 Skill（RI-022）
    # ------------------------------------------------------------------

    def list_breakdown_skills(self) -> dict:
        """列出当前可用（已启用）的爆款拆解 Skill：内置 + RI-017 受管目录。"""
        payload = skills_mod.list_breakdown_skills_payload(self.project_root)
        payload["root"] = "skills/builtin + ~/.follvkit/skills"
        return payload

    def _skill_info(self, name: str, *, include_disabled: bool = False) -> dict | None:
        wanted = (name or "").strip()
        if not wanted:
            return None
        return skills_mod.find_breakdown_skill(wanted, self.project_root,
                                               include_disabled=include_disabled)

    def _default_skill_info(self) -> dict | None:
        return self._skill_info(skills_mod.DEFAULT_SKILL_NAME)

    def _resolve_selected_skill(self, payload: dict, settings: dict) -> dict | None:
        requested = str(
            payload.get("skill") or payload.get("skillName")
            or settings.get("skill") or settings.get("skillName") or ""
        ).strip()
        if requested:
            record = self._skill_info(requested)
            if not record:
                raise StudioStoreError(f"所选爆款拆解 Skill「{requested}」不存在、未启用或不带爆款拆解标记")
            return record
        return self._default_skill_info()

    @staticmethod
    def _is_skill_execution(skill_record: dict | None) -> bool:
        return bool(skill_record and not skill_record.get("isDefault"))

    def _build_prompt(self, work: dict, materials: list[dict], dims: list[str],
                      persona: str, question: str, settings: dict, plan: dict,
                      skill_record: dict | None) -> str:
        settings = settings or {}
        question_text = _clean(question or settings.get("question") or "")
        if self._is_skill_execution(skill_record) and skill_record:
            return self._build_external_skill_prompt(
                work, materials, persona, question_text, settings, skill_record)
        prompt = analysis.build_prompt(
            work, materials, dims, persona, question_text, settings,
            business_prompt=(plan or {}).get("prompt") or "")
        if skill_record:
            instructions = skills_mod.load_skill_instructions(skill_record, self.project_root)
            if instructions:
                prompt = (
                    f"{prompt}\n"
                    f"【爆款拆解 Skill：{skill_record.get('displayName') or skill_record['name']}】\n"
                    f"{instructions}\n"
                    "请按上面的 Skill 指令执行，并仍按所选维度的证据契约返回结果。\n"
                )
        return prompt

    def _build_external_skill_prompt(self, work: dict, materials: list[dict], persona: str,
                                     question: str, settings: dict,
                                     skill_record: dict) -> str:
        instructions = skills_mod.load_skill_instructions(skill_record, self.project_root)
        material_lines = []
        for material in materials:
            if material.get("excluded") or not analysis.material_ready(material):
                continue
            text = (material.get("text") or "").strip()
            limit = 6000 if material.get("kind") == "comments" else 3000
            excerpt = text[:limit] + ("…（仅展示部分样本）" if len(text) > limit else "")
            material_lines.append(
                f"- [{material['id']}] {KIND_LABELS.get(material.get('kind'), material.get('kind'))}"
                f"（{material.get('source') or '未知来源'}，v{material.get('version', 1)}）：{excerpt}"
            )
        persona_fields = ""
        persona_material = next((m for m in materials if m.get("kind") == "persona"), None)
        if persona_material:
            persona_fields = "\n".join(
                f"- {key}：{str(value)[:600]}"
                for key, value in (persona_material.get("meta", {}).get("fields") or {}).items()
            )
        persona_name = persona or (persona_material or {}).get("meta", {}).get("name", "")
        return (
            f"请执行爆款拆解 Skill「{skill_record.get('displayName') or skill_record['name']}」"
            f"（{skill_record.get('name')}）。\n"
            f"作品：{work.get('title') or '未命名作品'} · 平台：{work.get('platform') or '未提供'}"
            f"{' · 原链接：' + work.get('url') if work.get('url') else ''}\n"
            f"关注问题：{question or '这条作品为什么有效，有什么可复刻和可验证的地方'}\n"
            f"画像：{persona_name or '未选择画像'}\n\n"
            f"【Skill 指令】\n{instructions or '按爆款拆解通用流程执行。'}\n\n"
            f"【已确认材料（{len(material_lines)} 项）】\n"
            + ("\n".join(material_lines) if material_lines else "（无）")
            + f"\n\n【画像字段】\n{persona_fields or '（未选择画像）'}\n\n"
            "【输出要求】\n"
            "只使用以上材料，禁止编造原文、评论、数据或镜头。"
            "可以直接返回 Markdown（用 ## 分节），也可以返回通用 JSON："
            '{"title":"...","summary":"...","sections":[{"title":"...","markdown":"..."}],'
            '"ideas":[{"title":"...","angle":"...","audience":"...","risk":"...","sourceQuote":"..."}],'
            '"sources":[{"materialId":"...","quote":"材料原文摘录","source":"..."}],"missing":[]}。'
            "证据必须逐字来自材料原文；材料不够就写进 missing 并说明缺什么。\n"
        )

    # ------------------------------------------------------------------
    # 作品与材料
    # ------------------------------------------------------------------

    def create_work(self, payload: dict) -> dict:
        with self._note_lock:
            return self._create_work(payload)

    def _create_work(self, payload: dict) -> dict:
        self.ensure_ready()
        raw = _clean(payload.get("input") or payload.get("share_text") or "")
        parsed = collector.parse_share_text(raw) if raw else {}
        url = _clean(payload.get("url") or parsed.get("url") or "", 8192)
        if url:
            existing = self._find_note(url)
            if existing:
                return self.work_detail(existing)
        title = _clean(payload.get("title") or parsed.get("title") or "", 300)
        platform = _clean(payload.get("platform") or parsed.get("platform") or "", 40)
        author = _clean(payload.get("author") or parsed.get("author") or "", 120)
        body = _clean(payload.get("body") or parsed.get("body") or "")
        work = self.store.create_work(
            title=title,
            platform=platform,
            form=_clean(payload.get("form") or "", 20),
            author=author,
            url=url,
            share_text=raw,
            note=_clean(payload.get("note") or "", 4000),
            persona=_clean(payload.get("persona") or "", 120),
            labels=payload.get("labels") if isinstance(payload.get("labels"), list) else [],
            status="draft",
            origin=_clean(payload.get("origin") or "manual", 20),
        )
        if raw:
            self.store.upsert_material(
                work["id"], slot="share_text", kind="note", source="share_text", text=raw,
                title="分享原文", status="available", meta={"platform": platform},
            )
        if title:
            self.store.upsert_material(
                work["id"], slot="title", kind="title", source="share_text" if raw else "manual",
                text=title, title="标题", status="available",
                meta={"platform": platform}, sha256=_sha(title),
            )
        if body:
            self.store.upsert_material(
                work["id"], slot="body", kind="body", source="manual", text=body,
                title="正文", status="available", meta={"complete": True}, sha256=_sha(body),
                confirmed=True,
            )
        if title or body:
            self.store.update_work(work["id"], {"status": "ready"})
        return self.work_detail(work["id"])

    def work_detail(self, work_id: str) -> dict:
        self.ensure_ready()
        work = self.store.get_work(work_id)
        if not work:
            raise NotFound("作品不存在")
        materials = self.store.list_materials(work_id)
        runs = self.store.list_runs(work_id)
        latest = self.store.get_run(runs[0]["id"]) if runs else None
        events = self.store.list_collect_events(work_id)
        exports = self.store.list_exports(work_id=work_id)
        public_materials = [self._material_public(m) for m in materials]
        missing = self._missing_rows(public_materials)
        impact = self.impact(work_id, latest["id"]) if latest else {"affected": [], "changed": []}
        return {
            "work": self._work_public(work, public_materials, runs, latest),
            "materials": public_materials,
            "materialVersions": {m["id"]: self.store.get_material_versions(m["id"])
                                 for m in materials if m["kind"] in {"title", "body", "comments", "metrics"}},
            "missing": missing,
            "collectEvents": [self._event_public(e) for e in events],
            "runs": [self._run_summary(r) for r in runs],
            "latestRun": self._run_summary(latest) if latest else None,
            "exports": [self._export_public(e) for e in exports],
            "impact": impact,
            "coverage": self._coverage(public_materials, latest),
        }

    def list_works(self, *, query: str = "", platform: str = "", form: str = "",
                   status: str = "", limit: int = 50, offset: int = 0) -> dict:
        self.ensure_ready()
        rows = self.store.list_works(query=query, platform=platform, form=form,
                                     status=status, limit=limit, offset=offset)
        items = []
        for work in rows:
            materials = [self._material_public(m) for m in self.store.list_materials(work["id"])]
            runs = self.store.list_runs(work["id"], limit=5)
            latest = self.store.get_run(runs[0]["id"]) if runs else None
            items.append({
                **self._work_public(work, materials, runs, latest),
                "coverage": self._coverage(materials, latest),
                "latestRun": self._run_summary(latest) if latest else None,
                "runCount": len(runs),
            })
        return {"items": items, "total": len(items), "limit": limit, "offset": offset}

    def patch_work(self, work_id: str, payload: dict) -> dict:
        patch = {}
        for key in ("title", "platform", "form", "author", "author_id", "url", "note",
                    "persona", "labels", "status"):
            if key in payload:
                patch[key] = payload[key]
        work = self.store.update_work(work_id, patch, payload.get("revision"))
        if isinstance(patch.get("title"), str) and patch["title"].strip():
            self.store.upsert_material(
                work_id, slot="title", kind="title", source="manual", text=patch["title"].strip(),
                title="标题", status="available", confirmed=True, meta={"corrected": True},
                sha256=_sha(patch["title"]))
        return self.work_detail(work["id"])

    def collect(self, work_id: str, *, input_text: str | None = None, fixture: str | None = None,
                browser: bool = False, comment_limit: int = 20, form: str | None = None) -> dict:
        self.ensure_ready()
        work = self.store.get_work(work_id)
        if not work:
            raise NotFound("作品不存在")
        raw = _clean(input_text if input_text is not None else work.get("share_text") or "")
        parsed = collector.parse_share_text(raw) if raw else {}
        incoming = parsed.get("url")
        if incoming and not fixture and _note_key(incoming) != _note_key(work.get("url") or ""):
            target = self._find_note(incoming)
            if target != work_id:
                detail = self.create_work({"input": raw, "persona": work.get("persona") or "", "form": form})
                work_id = detail["work"]["id"]
                work = self.store.get_work(work_id)
        if raw and raw != work.get("share_text"):
            update = {"share_text": raw}
            if not work.get("url") and parsed.get("url"):
                update["url"] = parsed["url"]
            if not work.get("title") and parsed.get("title"):
                update["title"] = parsed["title"]
            if not work.get("platform") and parsed.get("platform"):
                update["platform"] = parsed["platform"]
            if not work.get("author") and parsed.get("author"):
                update["author"] = parsed["author"]
            if form:
                update["form"] = form
            work = self.store.update_work(work_id, update)
            self.store.upsert_material(
                work_id, slot="share_text", kind="note", source="share_text", text=raw,
                title="分享原文", status="available",
                meta={"platform": work.get("platform") or ""})
        if parsed.get("title"):
            self.store.upsert_material(
                work_id, slot="title", kind="title", source="share_text",
                text=parsed["title"], title="标题", status="available",
                meta={"platform": work.get("platform") or ""}, sha256=_sha(parsed["title"]))
        if parsed.get("body"):
            self.store.upsert_material(
                work_id, slot="body", kind="body", source="manual", text=parsed["body"],
                title="正文", status="available", meta={"complete": True, "body_source": "pasted"},
                sha256=_sha(parsed["body"]), confirmed=True)
        if parsed.get("author") and not work.get("author"):
            work = self.store.update_work(work_id, {"author": parsed["author"]})

        url = (parsed.get("url") or "").strip()
        result: collector.PageResult | None = None
        if fixture:
            result = collector.fetch_fixture(fixture)
        elif url:
            result = self.fetcher(url)
            from follvkit import xhs_browser
            if xhs_browser.allowed(url):
                result.images = [src for src in result.images if "picasso-static.xiaohongshu.com/" not in src]
                if "picasso-static.xiaohongshu.com/" in result.cover:
                    result.cover = result.images[0] if result.images else ""
            if browser and xhs_browser.allowed(url) and not parsed.get("body"):
                result.comment_limit = comment_limit if comment_limit in (20, 100, 300) else 20
                if xhs_browser.needs_browser(result):
                    result.reason = xhs_browser.session(result)
        if result:
            self.store.add_collect_event(
                work_id, url=result.url or url, status=result.status, attempts=result.attempts,
                http_status=result.http_status, bytes=result.bytes,
                final_url=result.final_url, reason=result.reason,
                detail={"content_type": result.content_type, "source": result.source},
            )
            if result.final_url and not work.get("url"):
                work = self.store.update_work(work_id, {"url": result.final_url})
            safe_title = (result.title or "").strip()
            generic = (not safe_title or safe_title in {"小红书", "抖音", "登录", "首页"}
                       or any(marker in safe_title for marker in
                              ("登录", "验证", "页面不存在", "笔记不存在")))
            if safe_title and not generic:
                if not work.get("title"):
                    work = self.store.update_work(work_id, {"title": safe_title})
                self.store.upsert_material(
                    work_id, slot="title", kind="title",
                    source=result.source or "webpage", text=result.title, title="标题",
                    status="available" if result.readable else "partial",
                    meta={"platform": result.platform or work.get("platform") or "",
                          "url": result.final_url or url},
                    sha256=_sha(result.title))
            if result.body:
                self.store.upsert_material(
                    work_id, slot="body", kind="body", source="webpage", text=result.body,
                    title="正文", status="available",
                    meta={"complete": True, "url": result.final_url,
                          "fetched_at": _now()},
                    sha256=_sha(result.body))
            else:
                reason = result.reason or "没有取到正文"
                self.store.upsert_material(
                    work_id, slot="body", kind="body", source=result.source or "webpage",
                    text="", title="正文", status="restricted" if result.status == "restricted" else "unavailable",
                    meta={"reason": reason, "url": result.final_url or url,
                          "fetched_at": _now(), "attempts": result.attempts,
                          "http_status": result.http_status})
            if result.engagement:
                from .engagement import save
                save(self.store, work_id, result.engagement)
            if result.cover:
                self._store_remote_cover(work_id, result.cover)
            if result.images and result.status == "complete":
                for index, image_url in enumerate(result.images[:6]):
                    self._store_remote_image(work_id, image_url, index)
            if result.author and not work.get("author"):
                self.store.update_work(work_id, {"author": result.author})
            if result.platform and not work.get("platform"):
                self.store.update_work(work_id, {"platform": result.platform})
        elif not url:
            self.store.add_collect_event(
                work_id, url="", status="complete" if parsed.get("has_readable_text") else "unavailable",
                reason="" if parsed.get("has_readable_text") else "没有链接，也没有可读的标题/正文",
                detail={"source": "share_text"})

        materials = [self._material_public(m) for m in self.store.list_materials(work_id)]
        readable = any(m["kind"] in {"title", "body"} and m["status"] in {"available", "partial"}
                       and (m.get("text") or "").strip() for m in materials)
        self.store.update_work(work_id, {"status": "ready" if readable else "draft"})
        detail = self.work_detail(work_id)
        detail["collect"] = {
            "status": result.status if result else ("complete" if parsed.get("has_readable_text") else "unavailable"),
            "reason": result.reason if result else "",
            "attempts": result.attempts if result else 0,
            "httpStatus": result.http_status if result else 0,
            "finalUrl": result.final_url if result else "",
            "sampleSize": len(result.engagement.get("comments", [])) if result and result.comment_limit else None,
            "metricCount": len(result.engagement.get("values", {})) if result and result.comment_limit else None,
            "newMissing": detail["missing"],
            "readable": readable,
        }
        return detail

    def _store_remote_cover(self, work_id: str, url: str) -> None:
        try:
            data = self._download(url, max_bytes=8 * 1024 * 1024)
            if not data:
                return
            suffix = self._image_suffix(data)
            if not suffix:
                return
            name = f"remote_cover_{uuid.uuid4().hex[:8]}{suffix}"
            path = self._asset_path(work_id, name)
            path.write_bytes(data)
            self.register_image(work_id, path, index=0, kind="cover", original_name=url)
        except Exception:  # noqa: BLE001 —— 远程封面是增强项，失败不影响正文
            return

    def _store_remote_image(self, work_id: str, url: str, index: int) -> None:
        try:
            data = self._download(url, max_bytes=6 * 1024 * 1024)
            if not data:
                return
            suffix = self._image_suffix(data)
            if not suffix:
                return
            name = f"remote_{index + 1:02d}_{uuid.uuid4().hex[:6]}{suffix}"
            path = self._asset_path(work_id, name)
            path.write_bytes(data)
            self.register_image(work_id, path, index=index, kind="image", original_name=url)
        except Exception:  # noqa: BLE001
            return

    def _download(self, url: str, max_bytes: int) -> bytes:
        import urllib.request
        try:
            collector.validate_url(url)
        except ValueError:
            return b""
        request = urllib.request.Request(url, headers={"User-Agent": collector.USER_AGENT})
        try:
            # 跳转也要逐跳校验，避免首跳合法、二跳指向内网
            guard = collector._RedirectGuard(True)  # noqa: SLF001 —— 同包内的受控跳转守卫
            opener = urllib.request.build_opener(guard)
            with opener.open(request, timeout=collector.TIMEOUT) as response:
                content_type = response.headers.get("Content-Type", "")
                if not content_type.lower().startswith("image/"):
                    return b""
                data = response.read(max_bytes + 1)
                return data if len(data) <= max_bytes else b""
        except Exception:  # noqa: BLE001
            return b""

    @staticmethod
    def _image_suffix(data: bytes) -> str:
        if data.startswith(b"\x89PNG"):
            return ".png"
        if data.startswith(b"\xff\xd8"):
            return ".jpg"
        if data.startswith(b"GIF8"):
            return ".gif"
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return ".webp"
        return ""

    def _asset_path(self, work_id: str, name: str) -> Path:
        folder = self.assets_dir / work_id
        folder.mkdir(parents=True, exist_ok=True)
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", name)[:120]
        return folder / safe

    # ------------------------------------------------------------------
    # 手动补料 / 修正
    # ------------------------------------------------------------------

    def add_manual(self, work_id: str, payload: dict) -> dict:
        self.ensure_ready()
        if not self.store.get_work(work_id):
            raise NotFound("作品不存在")
        kind = str(payload.get("kind") or "").strip()
        text = _clean(payload.get("text") or "")
        if kind == "title":
            if not text.strip():
                raise StudioStoreError("标题不能为空")
            self.store.upsert_material(
                work_id, slot="title", kind="title", source="manual", text=text.strip(),
                title="标题", status="available", confirmed=True,
                meta={"corrected": True}, sha256=_sha(text))
            self.store.update_work(work_id, {"title": text.strip()[:300], "status": "ready"})
        elif kind == "body":
            if not text.strip():
                raise StudioStoreError("正文不能为空")
            self.store.upsert_material(
                work_id, slot="body", kind="body", source="manual", text=text.strip(),
                title="正文", status="available", confirmed=True,
                meta={"complete": bool(payload.get("complete", True)), "corrected": True},
                sha256=_sha(text))
            self.store.update_work(work_id, {"status": "ready"})
        elif kind == "comments":
            parsed = media.parse_comments(text)
            material = self.store.upsert_material(
                work_id, slot="comments", kind="comments", source="manual",
                text="\n".join(f"@{c['user']}：{c['text']}" if c["user"] else c["text"]
                               for c in parsed["comments"]),
                title="评论样本", status="available", confirmed=True,
                meta={"comments": parsed["comments"], "sample_size": parsed["sample_size"],
                      "sampling": parsed["sampling"], "source": payload.get("source") or "manual"},
            )
            return {"ok": True, "material": self._material_public(material)}
        elif kind == "metrics":
            data = media.parse_metrics(payload.get("meta") or {"values": payload.get("values") or {}})
            if not data["values"]:
                raise StudioStoreError("至少填一个指标值")
            lines = [f"{key}: {int(value) if float(value).is_integer() else value}"
                     for key, value in data["values"].items()]
            if data.get("sampled_at"):
                lines.append(f"sampled_at: {data['sampled_at']}")
            if data.get("window"):
                lines.append(f"window: {data['window']}")
            material = self.store.upsert_material(
                work_id, slot="metrics", kind="metrics", source="manual",
                text="\n".join(lines), title="互动数据", status="available", confirmed=True,
                meta={**data, **({"baseline": data.get("baseline") or {}})})
            return {"ok": True, "material": self._material_public(material)}
        elif kind == "persona":
            name = str(payload.get("persona") or self.store.get_work(work_id).get("persona") or "").strip()
            if not name:
                raise StudioStoreError("请选择一个画像")
            material = self._attach_persona(work_id, name)
            self.store.update_work(work_id, {"persona": name})
            return {"ok": True, "material": self._material_public(material)}
        elif kind in {"subtitle", "transcript"}:
            parsed = None
            if "-->" in text:
                parsed = media.parse_subtitle(text)
                transcript = parsed["text"]
                segments = parsed["segments"]
            else:
                transcript = text
                segments = []
            mat = self.store.upsert_material(
                work_id, slot="transcript", kind="transcript", source="manual",
                text=transcript, title="转写/字幕", status="available", confirmed=True,
                meta={"segments": segments, "engine": "manual" if not segments else "SRT/VTT",
                      "duration": (segments[-1]["end"] if segments else 0)})
            return {"ok": True, "material": self._material_public(mat)}
        else:
            raise StudioStoreError("不支持的材料类型")
        return self.work_detail(work_id)

    def _attach_persona(self, work_id: str, name: str) -> dict:
        folder = self.personas_dir / name
        if not name or not folder.is_dir():
            raise StudioStoreError(f"画像「{name}」不存在")
        fields: dict[str, str] = {}
        for filename in ("identity.md", "audience.md", "style.md", "platforms.md",
                         "preferences.md", "memory.md"):
            path = folder / filename
            if path.is_file():
                content = path.read_text(encoding="utf-8").strip()
                if content:
                    fields[filename.replace(".md", "")] = content
        if not fields:
            raise StudioStoreError("画像文件为空")
        text = "\n\n".join(f"## {key}\n{value}" for key, value in fields.items())
        return self.store.upsert_material(
            work_id, slot="persona", kind="persona", source="profile", text=text[:60_000],
            title=f"画像 · {name}", status="available", confirmed=True,
            meta={"name": name, "fields": fields, "selected": list(fields.keys())})

    def patch_material(self, material_id: str, payload: dict) -> dict:
        material = self.store.get_material(material_id)
        if not material:
            raise NotFound("材料不存在")
        patch: dict[str, Any] = {}
        if "text" in payload:
            patch["text"] = _clean(payload.get("text") or "")
            patch["source"] = "manual"
            patch["confirmed"] = True
            if material["kind"] in {"body", "title", "transcript", "comments", "metrics",
                                    "image", "cover"} and patch["text"].strip():
                patch["status"] = "available"
        if "excluded" in payload:
            patch["excluded"] = bool(payload.get("excluded"))
        if "meta" in payload and isinstance(payload.get("meta"), dict):
            patch["meta"] = payload["meta"]
        if material["kind"] == "comments" and "text" in payload:
            parsed = media.parse_comments(patch["text"])
            patch["meta"] = {**(material.get("meta") or {}),
                             "comments": parsed["comments"],
                             "sample_size": parsed["sample_size"],
                             "sampling": parsed["sampling"]}
        if material["kind"] == "metrics" and "text" in payload:
            values = {}
            for line in patch["text"].splitlines():
                if ":" in line:
                    key, value = line.split(":", 1)
                    values[key.strip()] = value.strip()
            data = media.parse_metrics({"values": values})
            patch["meta"] = {**(material.get("meta") or {}), **data}
        if material["kind"] == "transcript" and "text" in payload and "-->" in patch["text"]:
            parsed = media.parse_subtitle(patch["text"])
            patch["text"] = parsed["text"]
            patch["meta"] = {**(material.get("meta") or {}), "segments": parsed["segments"]}
        updated = self.store.patch_material(material_id, patch)
        if material["kind"] == "title" and patch.get("text", "").strip():
            self.store.update_work(material["work_id"], {"title": patch["text"].strip()[:300]})
        return {"ok": True, "material": self._material_public(updated),
                "versions": self.store.get_material_versions(material_id)[:5]}

    # ------------------------------------------------------------------
    # 上传原件
    # ------------------------------------------------------------------

    def register_image(self, work_id: str, path: str | Path, *, index: int = 0,
                       kind: str = "image", original_name: str = "") -> dict:
        if not self.store.get_work(work_id):
            raise NotFound("作品不存在")
        path = Path(path)
        if not path.is_file():
            raise StudioStoreError("文件不存在")
        try:
            path.resolve().relative_to(self.assets_dir.resolve())
        except ValueError as exc:
            raise StudioStoreError("上传文件不在实验台资源目录") from exc
        suffix = path.suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
            raise StudioStoreError("不支持的图片格式")
        try:
            info = media.image_info(path)
        except Exception as exc:  # noqa: BLE001
            raise StudioStoreError(f"图片无法读取：{exc}") from exc
        slot = "cover" if kind == "cover" else f"image:{index}"
        label = "[封面]" if kind == "cover" else f"[图片 {index + 1}]"
        base_text = f"{label} {info['width']}x{info['height']}"
        ocr_error = ""
        ocr_lines: list[dict] = []
        ocr_text = ""
        try:
            ocr = media.ocr_image(path)
            ocr_text = ocr["text"]
            ocr_lines = ocr["lines"]
        except Exception as exc:  # noqa: BLE001
            ocr_error = str(exc)
        text = base_text + ("\n" + ocr_text if ocr_text else "")
        material = self.store.upsert_material(
            work_id, slot=slot, kind=kind, source="ocr" if ocr_text else "upload",
            text=text, title=original_name or f"图片 {index + 1}",
            status="available" if ocr_text else "partial",
            meta={"path": str(path.relative_to(self.root)),
                  "index": 0 if kind == "cover" else index,
                  "width": info["width"], "height": info["height"],
                  "ocr_lines": ocr_lines, "ocr_error": ocr_error,
                  "original_name": original_name},
        )
        return self._material_public(material)

    def register_video(self, work_id: str, path: str | Path, *, original_name: str = "") -> dict:
        if not self.store.get_work(work_id):
            raise NotFound("作品不存在")
        path = Path(path)
        try:
            path.resolve().relative_to(self.assets_dir.resolve())
        except ValueError as exc:
            raise StudioStoreError("上传文件不在实验台资源目录") from exc
        try:
            info = media.video_info(path)
        except Exception as exc:  # noqa: BLE001
            raise StudioStoreError(str(exc)) from exc
        audio, audio_note = media.has_audio(path)
        frames: list[dict] = []
        frame_error = ""
        try:
            frames = media.extract_keyframes(path, path.parent / f"{path.stem}_frames", 6)
        except Exception as exc:  # noqa: BLE001
            frame_error = str(exc)
        lines = [f"[视频] {info['width']}x{info['height']}，{info['duration']:.1f}s，"
                 f"{info['fps']:.1f}fps"]
        for frame in frames:
            lines.append(f"[关键帧] {frame['time']:.1f}s")
        text = "\n".join(lines)
        work_prefix = Path("assets") / work_id
        frame_rows = []
        for frame in frames:
            rel = Path(frame["path"]).relative_to(self.root)
            frame_rows.append({**frame,
                               "path": str(rel),
                               "rel": str(rel.relative_to(work_prefix))})
        material = self.store.upsert_material(
            work_id, slot="video", kind="video", source="upload", text=text,
            title=original_name or "视频", status="partial" if not frames or not audio else "available",
            meta={"path": str(path.relative_to(self.root)), **info, "has_audio": audio,
                  "audio_note": audio_note, "frames": frame_rows,
                  "frame_error": frame_error, "transcript_status": "not_started"},
        )
        return self._material_public(material)

    def register_subtitle_file(self, work_id: str, path: str | Path) -> dict:
        path = Path(path)
        try:
            path.resolve().relative_to(self.assets_dir.resolve())
        except ValueError as exc:
            raise StudioStoreError("上传文件不在实验台资源目录") from exc
        raw = path.read_text(encoding="utf-8", errors="replace")
        parsed = media.parse_subtitle(raw)
        self.store.upsert_material(
            work_id, slot="subtitle", kind="subtitle", source="upload", text=raw[:120_000],
            title="字幕原件", status="available",
            meta={"segments": parsed["segments"], "duration": parsed["segments"][-1]["end"]})
        material = self.store.upsert_material(
            work_id, slot="transcript", kind="transcript", source="upload",
            text=parsed["text"], title="字幕转写", status="available",
            meta={"segments": parsed["segments"], "engine": "SRT/VTT",
                  "duration": parsed["segments"][-1]["end"]})
        return self._material_public(material)

    def transcribe_video(self, work_id: str) -> dict:
        material = self.store.get_material_by_slot(work_id, "video")
        if not material:
            raise StudioStoreError("这条作品还没有视频")
        meta = material.get("meta") or {}
        if not meta.get("has_audio"):
            raise StudioStoreError("视频没有音轨，无法转写；可上传字幕文件")
        asset = self.root / meta.get("path", "")
        if not asset.is_file():
            raise StudioStoreError("视频原件不在实验台目录里")
        try:
            result = media.transcribe(asset)
        except Exception as exc:  # noqa: BLE001
            self.store.upsert_material(
                work_id, slot="transcript", kind="transcript", source="asr", text="",
                title="音频转写", status="failed",
                meta={"error": str(exc), "engine": "faster-whisper"})
            raise StudioStoreError(str(exc)) from exc
        transcript = self.store.upsert_material(
            work_id, slot="transcript", kind="transcript", source="asr",
            text=result["text"], title="音频转写", status="available",
            meta={"segments": result["segments"], "engine": "faster-whisper",
                  "model": result.get("model"), "duration": result.get("duration")})
        self.store.patch_material(material["id"], {"meta": {"transcript_status": "done"}})
        return {"ok": True, "material": self._material_public(transcript)}

    def asset_response_path(self, rel: str) -> Path:
        target = (self.assets_dir / rel).resolve()
        root = self.assets_dir.resolve()
        if root != target and root not in target.parents:
            raise StudioStoreError("非法资源路径")
        if not target.is_file():
            raise NotFound("资源不存在")
        return target

    # ------------------------------------------------------------------
    # 方案
    # ------------------------------------------------------------------

    def list_plans(self) -> dict:
        self.ensure_ready()
        plans = [self._plan_public(p) for p in self.store.list_plans(include_archived=True)]
        return {
            "items": plans,
            "presets": [p for p in plans if p["kind"] == "system" and not p["archived"]],
            "personal": [p for p in plans if p["kind"] == "personal" and not p["archived"]],
            "archived": [p for p in plans if p["archived"]],
            "defaultId": next((p["id"] for p in plans if p["isDefault"]), DEFAULT_PLAN_ID),
        }

    def save_plan(self, payload: dict) -> dict:
        self.ensure_ready()
        plan_id = payload.get("id")
        existing = self.store.get_plan(str(plan_id)) if plan_id else None
        if plan_id and not existing:
            raise NotFound("方案不存在")
        name = str(payload.get("name") or (existing or {}).get("name") or "").strip()
        if not name:
            raise StudioStoreError("方案名称不能为空")
        raw_dims = payload.get("dimensions")
        if raw_dims is None:
            raw_dims = (existing or {}).get("dimensions") or []
        dims = ordered([d for d in raw_dims if isinstance(d, str)])
        if not dims:
            raise StudioStoreError("至少选择一个维度")
        merged_settings = {**((existing or {}).get("settings") or {}),
                           **(payload.get("settings") or {})}
        settings = self._clean_settings(merged_settings)
        base = {
            "name": name[:80],
            "description": _clean(payload.get("description", (existing or {}).get("description") or ""), 500),
            "form": payload.get("form") or (existing or {}).get("form") or "any",
            "dimensions": dims,
            "prompt": _clean(payload.get("prompt", (existing or {}).get("prompt") or ""), 8000),
            "settings": settings,
        }
        if plan_id:
            plan = existing
            if plan["kind"] == "system":
                raise StudioStoreError("系统预设不能直接修改，请复制为个人方案")
            updated = self.store.update_plan(str(plan_id), base, payload.get("revision"),
                                             note=str(payload.get("note") or "保存"))
            if payload.get("isDefault"):
                self.store.set_default_plan(updated["id"])
            return self._plan_public(self.store.get_plan(updated["id"]) or updated)
        created = self.store.create_plan(
            kind="personal", **base,
            base_plan_id=str(payload.get("basePlanId") or ""),
            is_default=bool(payload.get("isDefault")),
        )
        return self._plan_public(created)

    def duplicate_plan(self, plan_id: str, name: str | None = None) -> dict:
        self.ensure_ready()
        source = self.store.get_plan(plan_id)
        if not source:
            raise NotFound("方案不存在")
        created = self.store.create_plan(
            kind="personal",
            name=(name or f"{source['name']} 副本")[:80],
            description=source.get("description") or "",
            form=source.get("form") or "any",
            dimensions=source.get("dimensions") or [],
            prompt=source.get("prompt") or "",
            settings=source.get("settings") or {},
            base_plan_id=source["id"],
        )
        return self._plan_public(created)

    def archive_plan(self, plan_id: str, archived: bool = True) -> dict:
        plan = self.store.get_plan(plan_id)
        if not plan:
            raise NotFound("方案不存在")
        if plan["kind"] == "system":
            raise StudioStoreError("系统预设不能归档")
        return self._plan_public(self.store.archive_plan(plan_id, archived))

    def plan_detail(self, plan_id: str) -> dict:
        plan = self.store.get_plan(plan_id)
        if not plan:
            raise NotFound("方案不存在")
        return {
            "plan": self._plan_public(plan),
            "versions": self.store.plan_versions(plan_id),
        }

    def _clean_settings(self, settings: dict) -> dict:
        out = {}
        try:
            out["topic_count"] = max(1, min(MAX_TOPICS, int(settings.get("topic_count") or 3)))
        except (TypeError, ValueError):
            out["topic_count"] = 3
        out["output"] = settings.get("output") if settings.get("output") in {"brief", "report"} else "report"
        out["engine"] = settings.get("engine") if settings.get("engine") in {"local", "agent"} else "local"
        if settings.get("question"):
            out["question"] = _clean(settings["question"], 2000)
        if settings.get("persona"):
            out["persona"] = _clean(settings["persona"], 120)
        if settings.get("debug_fail_dimension") in DIMENSION_IDS:
            out["debug_fail_dimension"] = settings["debug_fail_dimension"]
        return out

    # ------------------------------------------------------------------
    # 预览 / 运行
    # ------------------------------------------------------------------

    def _resolve_plan(self, plan_id: str | None, version: int | None) -> dict:
        self.ensure_ready()
        pid = plan_id or next(
            (p["id"] for p in self.store.list_plans() if p.get("is_default")), DEFAULT_PLAN_ID)
        plan = self.store.get_plan(pid)
        if not plan:
            plan = self.store.get_plan(DEFAULT_PLAN_ID)
        if not plan:
            raise StudioStoreError("找不到可用方案")
        if version:
            history = {v["version"]: v for v in self.store.plan_versions(plan["id"])}
            snap = history.get(int(version))
            if not snap:
                raise StudioStoreError(f"方案版本 v{version} 不存在")
            snapshot = snap["snapshot"]
            return {
                "id": plan["id"], "name": snapshot.get("name") or plan["name"],
                "dimensions": snapshot.get("dimensions") or [], "settings": snapshot.get("settings") or {},
                "prompt": snapshot.get("prompt") or "", "version": int(version),
                "kind": plan["kind"],
            }
        return {
            "id": plan["id"], "name": plan["name"], "dimensions": plan.get("dimensions") or [],
            "settings": plan.get("settings") or {}, "prompt": plan.get("prompt") or "",
            "version": plan.get("version") or 1, "kind": plan.get("kind") or "personal",
        }

    def _snapshot_materials(self, work_id: str, persona: str = "") -> list[dict]:
        materials = [m for m in self.store.list_materials(work_id)
                     if not m.get("excluded") and m.get("kind") != "persona"]
        if persona:
            try:
                existing = next((m for m in self.store.list_materials(work_id)
                                 if m["kind"] == "persona"), None)
                if existing and (existing.get("meta") or {}).get("name") == persona:
                    materials.append(existing)
                else:
                    materials.append(self._attach_persona(work_id, persona))
            except StudioStoreError:
                pass
        return materials

    def preview(self, work_id: str, payload: dict) -> dict:
        work = self.store.get_work(work_id)
        if not work:
            raise NotFound("作品不存在")
        plan = self._resolve_plan(payload.get("planId"), payload.get("planVersion"))
        dims = ordered([d for d in (payload.get("dimensions") or plan["dimensions"]) if isinstance(d, str)])
        if not dims:
            dims = plan["dimensions"]
        persona = _clean(payload.get("persona") or plan["settings"].get("persona")
                         or work.get("persona") or "", 120)
        settings = self._clean_settings({**plan["settings"], **(payload.get("settings") or {})})
        skill_record = self._resolve_selected_skill(payload, settings)
        materials = self._snapshot_materials(work_id, persona)
        scope = analysis.scope_for(materials, dims)
        prompt = self._build_prompt(
            work, materials, dims, persona,
            _clean(payload.get("question") or settings.get("question") or ""),
            settings, plan, skill_record)
        includes_body = any(m["kind"] == "body" and analysis.material_ready(m) for m in materials)
        any_ready = any(analysis.material_ready(m) for m in materials)
        skill_execution = self._is_skill_execution(skill_record)
        can_run = scope["readyCount"] > 0 or (skill_execution and any_ready)
        estimate_calls = 1 if skill_execution else len(scope["ready"])
        return {
            "plan": plan,
            "dimensions": scope["dimensions"],
            "ready": scope["ready"],
            "blocked": scope["blocked"],
            "readyCount": scope["readyCount"],
            "selectedCount": scope["selectedCount"],
            "canRun": can_run,
            "missing": [m for m in self._missing_rows(
                [self._material_public(x) for x in materials]) if m["status"] != "available"],
            "includesBody": includes_body,
            "persona": persona,
            "prompt": _scrub(prompt),
            "promptChars": len(prompt),
            "skill": skill_record,
            "executionMode": "skill" if skill_execution else "dimensions",
            "external": {
                "engine": settings.get("engine") or "local",
                "sendsMaterials": settings.get("engine") == "agent",
                "materials": len([m for m in materials if analysis.material_ready(m)]),
                "note": ("本地规则分析，不外发材料" if settings.get("engine") != "agent"
                         else "会把下列材料摘要发送给已配置 Agent；需在开始前确认"),
            },
            "estimate": _token_estimate(
                len(prompt), len(scope["ready"]), settings.get("engine") or "local",
                calls=estimate_calls),
            "settings": settings,
            "materials": [self._material_public(m) for m in materials],
        }

    def create_run(self, work_id: str, payload: dict, *, idempotency_key: str = "") -> dict:
        work = self.store.get_work(work_id)
        if not work:
            raise NotFound("作品不存在")
        preview = self.preview(work_id, payload)
        if not preview["canRun"]:
            reasons = "；".join(
                f"{item['label']}缺{('、'.join(item['missing']))}" for item in preview["blocked"])
            raise StudioStoreError(f"没有可运行维度：{reasons or '材料不足'}")
        skill_record = preview.get("skill")
        execution_mode = preview.get("executionMode") or "dimensions"
        dims = [item["id"] for item in preview["dimensions"]]
        if execution_mode == "skill":
            dims = ["skill"]
        settings = dict(preview["settings"])
        if skill_record:
            settings["skill"] = skill_record.get("name") or ""
            settings["skillOrigin"] = skill_record.get("origin") or "builtin"
            settings["skillDisplayName"] = skill_record.get("displayName") or skill_record.get("name") or ""
            settings["skillTags"] = list(skill_record.get("tags") or [])
        settings["executionMode"] = execution_mode
        engine = settings.get("engine") or "local"
        agent_engine = {}
        if execution_mode == "skill":
            if engine != "agent":
                raise StudioStoreError(
                    "所选爆款拆解 Skill 需要 Agent 运行时；当前是本地规则模式，"
                    "请改用内置默认 Skill 的本地降级分析，或切换到 AI 分析")
        if engine == "agent":
            if not payload.get("authorizeExternal"):
                raise StudioStoreError("调用 AI 模型会外发材料并产生模型用量；请先明确授权")
            info = self.agent_info() or {}
            if not info.get("available") or not self.agent_runner:
                if execution_mode == "skill":
                    raise StudioStoreError(
                        "请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），"
                        "无法执行所选爆款拆解 Skill；请改用内置默认 Skill 的本地规则降级分析")
                raise StudioStoreError(
                    "请先在设置中配置大模型 API Key（当前运行环境没有可用的 Agent 运行时）；"
                    "也可改用本地规则分析")
            agent_engine = {"configured": True, **info}
        persona = preview["persona"]
        materials = self._snapshot_materials(work_id, persona)
        snapshot = {
            "captured_at": _now(),
            "work": {"id": work["id"], "title": work.get("title") or "",
                     "platform": work.get("platform") or "", "url": work.get("url") or ""},
            "materials": [self._snapshot_material(m) for m in materials],
            "persona": {"name": persona} if persona else None,
        }
        prompt = self._build_prompt(
            work, materials, dims if execution_mode != "skill" else preview["ready"],
            persona, _clean(payload.get("question") or settings.get("question") or ""),
            settings, preview["plan"], skill_record)
        engine_info = {
            "id": "local-rule" if engine != "agent" else "agent",
            "version": "1.0.0",
            "configured": agent_engine or {"engine": "local-rule"},
            "actual": {"engine": "local-rule", "model_calls": 0} if engine != "agent" else {},
            "note": ("本地规则分析器，不调用模型" if engine != "agent"
                     else "已配置 Agent；实际模型与用量在运行结束后写入"),
            "skill": skill_record or None,
            "executionMode": execution_mode,
        }
        run = self.store.create_run(
            work_id=work_id,
            plan_id=preview["plan"]["id"],
            plan_version=preview["plan"]["version"],
            dimensions=dims,
            snapshot=snapshot,
            prompt=prompt,
            persona=persona,
            question=settings.get("question") or "",
            settings=settings,
            engine=engine_info,
            idempotency_key=idempotency_key,
        )
        if run.get("deduplicated"):
            return self.run_detail(run["id"])
        self.store.update_work(work_id, {"status": "ready"})
        self._start(run["id"])
        return self.run_detail(run["id"])

    def _start(self, run_id: str) -> None:
        if self.synchronous:
            self.execute_run(run_id)
            return
        thread = threading.Thread(target=self.execute_run, args=(run_id,), daemon=True,
                                  name=f"breakdown-studio-{run_id}")
        with self._thread_lock:
            self._threads[run_id] = thread
        thread.start()

    def execute_run(self, run_id: str) -> None:
        run = self.store.get_run(run_id)
        if not run:
            return
        if run.get("status") in {"success", "partial", "failed", "cancelled", "interrupted"}:
            return
        # 取消可能发生在后台线程启动之前：先看一次取消标记，别把状态改回 running。
        if self.store.run_cancelled(run_id):
            return
        snapshot = run.get("snapshot") or {}
        settings = run.get("settings") or {}
        started = _now()
        model_calls = 0
        chars_in = 0
        if settings.get("engine") == "agent":
            info = self.agent_info() or {}
            if not info.get("available") or not self.agent_runner:
                message = ("请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），"
                           "无法执行所选爆款拆解 Skill；请改用内置默认 Skill 的本地规则降级分析"
                           if settings.get("executionMode") == "skill"
                           else "请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时）；"
                                "无法调用模型，请改用本地规则分析")
                self.store.update_run(run_id, {
                    "status": "failed", "phase": "执行失败",
                    "finished_at": _now(),
                    "error": message,
                })
                return
        try:
            self.store.update_run(run_id, {"status": "running", "phase": "分析中",
                                           "started_at": started})
            if settings.get("executionMode") == "skill":
                self._execute_whole_skill(run_id, run, snapshot, settings, started)
                return
            prior: list[dict] = []
            for item in run.get("items") or []:
                if self.store.run_cancelled(run_id):
                    return
                dim_id = item["dimension_id"]
                if item.get("status") in {"done", "failed", "blocked", "cancelled"}:
                    prior.extend((item.get("result") or {}).get("findings") or [])
                    continue
                self.store.update_item(run_id, dim_id, status="running", started_at=_now())
                try:
                    fail = settings.get("debug_fail_dimension")
                    if fail and fail == dim_id:
                        raise RuntimeError("验收用故障演练：这一项被标记为失败（不是真实分析错误）")
                    if settings.get("engine") == "agent" and self.agent_runner:
                        ctx = analysis.AnalysisContext(
                            work=snapshot.get("work") or {}, materials=snapshot.get("materials") or [],
                            persona=run.get("persona") or "", question=run.get("question") or "",
                            settings=settings, prior_findings=prior)
                        result = self._run_agent_dimension(dim_id, ctx, run)
                        model_calls += int(result.pop("_model_calls", 1))
                        chars_in += len(run.get("prompt") or "")
                    else:
                        ctx = analysis.AnalysisContext(
                            work=snapshot.get("work") or {}, materials=snapshot.get("materials") or [],
                            persona=run.get("persona") or "", question=run.get("question") or "",
                            settings=settings, prior_findings=prior)
                        result = analysis.analyze(dim_id, ctx)
                    result = analysis.validate_result(dim_id, result, snapshot)
                    analysis.stamp_finding_ids(result, run_id)
                    if self.store.run_cancelled(run_id):
                        return
                    status = result.get("status")
                    if status == "blocked":
                        self.store.update_item(run_id, dim_id, status="blocked",
                                              result=result, finished_at=_now())
                    elif status == "done":
                        self.store.update_item(run_id, dim_id, status="done",
                                              result=result, finished_at=_now())
                        self.store.add_findings(run_id, item["id"], dim_id,
                                                result.get("findings") or [])
                        prior.extend(result.get("findings") or [])
                    else:
                        self.store.update_item(
                            run_id, dim_id, status="failed", result=result,
                            error=result.get("error") or "分析失败", finished_at=_now())
                except Exception as exc:  # noqa: BLE001 —— 单项失败不拖垮其它项
                    if self.store.run_cancelled(run_id):
                        return
                    self.store.update_item(
                        run_id, dim_id, status="failed", error=str(exc)[:1000],
                        finished_at=_now())
                time.sleep(0.08)
            if self.store.run_cancelled(run_id):
                return
            items = self.store.run_items(run_id)
            summary = analysis.summarize_run(items)
            elapsed = int((_now() - started) * 1000)
            self.store.update_run(run_id, {
                "status": summary["status"],
                "phase": RUN_STATUS_LABELS.get(summary["status"], summary["status"]),
                "finished_at": _now(),
                "error": "" if summary["status"] != "failed" else "没有可用的分析结果",
                "usage": {
                    "model_calls": model_calls,
                    "chars_in": chars_in,
                    "elapsed_ms": elapsed,
                    "findings": summary["findings"],
                    "done": summary["done"],
                    "blocked": summary["blocked"],
                    "failed": summary["failed"],
                },
                "engine": {
                    **(run.get("engine") or {}),
                    "actual": {
                        "engine": "agent" if run.get("settings", {}).get("engine") == "agent"
                        else "local-rule",
                        "model_calls": model_calls,
                        **(
                            {
                                "runtime": (self.agent_info() or {}).get("runtime") or "agent",
                                "provider": (self.agent_info() or {}).get("provider") or "",
                                "model": (self.agent_info() or {}).get("model") or "未提供",
                            }
                            if run.get("settings", {}).get("engine") == "agent"
                            else {}
                        ),
                    },
                },
            })
        except Exception as exc:  # noqa: BLE001
            if not self.store.run_cancelled(run_id):
                self.store.update_run(run_id, {
                    "status": "failed", "phase": "执行失败", "finished_at": _now(),
                    "error": str(exc)[:1000],
                })
        finally:
            with self._thread_lock:
                self._threads.pop(run_id, None)

    def _execute_whole_skill(self, run_id: str, run: dict, snapshot: dict,
                             settings: dict, started: float) -> None:
        """外部/受管爆款拆解 Skill：一次 Agent 调用执行整个 Skill，结果归一成通用契约。"""
        item = next((row for row in run.get("items") or []
                     if row.get("dimension_id") == "skill"), None)
        dim_id = "skill"
        if item is not None:
            self.store.update_item(run_id, dim_id, status="running", started_at=_now())
        prompt = run.get("prompt") or ""
        skill_info = (run.get("engine") or {}).get("skill") or None
        if not skill_info:
            skill_info = self._skill_info(str(settings.get("skill") or ""), include_disabled=True)
        try:
            fail = settings.get("debug_fail_dimension")
            if fail and fail in {dim_id, "skill"}:
                raise RuntimeError("验收用故障演练：Skill 执行被标记为失败（不是真实分析错误）")
            if self.store.run_cancelled(run_id):
                return
            if not self.agent_runner:
                raise RuntimeError("请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），无法执行所选爆款拆解 Skill")
            raw = self.agent_runner(
                prompt,
                session_id=f"bs-{run['id']}-skill",
                usage_context={"operation": "breakdown-studio-skill",
                               "object_ref": f"run:{run['id']}",
                               "source_kind": "breakdown-studio",
                               "skill": settings.get("skill") or ""},
            )
            if skill_llm_runner.is_error_sentinel(raw):
                detail = str(raw or "").strip()[:240]
                raise RuntimeError(detail or "Skill 没有返回可解析内容")
            info_now = self.agent_info() or {}
            normalized = result_mod.normalize_skill_output(
                raw, work=snapshot.get("work") or {}, skill=skill_info)
            normalized["engine"] = {
                "id": info_now.get("mode") or "agent",
                "runtime": info_now.get("runtime") or "agent",
                "provider": info_now.get("provider") or "",
                "callsModel": True,
                "model": info_now.get("model") or "未提供",
            }
            if self.store.run_cancelled(run_id):
                return
            self.store.update_item(
                run_id, dim_id, status="done", finished_at=_now(),
                result={"status": "done", "findings": [],
                        "note": f"由 Skill「{(skill_info or {}).get('displayName') or settings.get('skill') or '拆解 Skill'}」执行"})
            elapsed = int((_now() - started) * 1000)
            self.store.update_run(run_id, {
                "status": "success",
                "phase": RUN_STATUS_LABELS.get("success", "已完成"),
                "finished_at": _now(),
                "error": "",
                "output": normalized,
                "usage": {
                    "model_calls": 1,
                    "chars_in": len(prompt),
                    "elapsed_ms": elapsed,
                    "findings": 0,
                    "done": 1,
                    "blocked": 0,
                    "failed": 0,
                },
                "engine": {
                    **(run.get("engine") or {}),
                    "actual": {
                        "engine": "agent",
                        "runtime": info_now.get("runtime") or "agent",
                        "provider": info_now.get("provider") or "",
                        "model_calls": 1,
                        "model": info_now.get("model") or "未提供",
                    },
                },
            })
        except Exception as exc:  # noqa: BLE001 —— 整次 Skill 失败要写清楚原因
            if self.store.run_cancelled(run_id):
                return
            message = str(exc)[:1000]
            if item is not None:
                self.store.update_item(run_id, dim_id, status="failed", error=message,
                                       finished_at=_now())
            self.store.update_run(run_id, {
                "status": "failed", "phase": "执行失败", "finished_at": _now(),
                "error": message,
                "engine": {
                    **(run.get("engine") or {}),
                    "actual": {
                        "engine": "agent",
                        "model_calls": 1,
                        "model": (self.agent_info() or {}).get("model") or "未提供",
                    },
                },
            })

    def _run_agent_dimension(self, dim_id: str, ctx: analysis.AnalysisContext, run: dict) -> dict:
        dim = dimension(dim_id)
        assert dim
        prompt = (
            f"{run.get('prompt') or ''}\n\n"
            f"只分析维度「{dim['label']}」({dim_id})。\n"
            "只返回 JSON，不要 Markdown 代码块。结构：\n"
            '{"dimensionId":"%s","status":"done","findings":[{"kind":"fact|interpretation|hypothesis|method",'
            '"text":"...","evidenceIds":["<材料ID>"],"evidence":[{"materialId":"<材料ID>",'
            '"quote":"材料原文摘录","locator":{}}],"explanation":"...","limitations":"...","method":"..."}],'
            '"missing":[]}\n'
            "evidence.quote 必须逐字出现在对应材料的原文里；找不到依据就不要写这条 finding。" % dim_id
        )
        raw = self.agent_runner(prompt, session_id=f"bs-{run['id']}-{dim_id}",  # type: ignore[misc]
                                usage_context={"operation": "breakdown-studio",
                                               "object_ref": f"run:{run['id']}",
                                               "source_kind": "breakdown-studio"})
        result = self._parse_agent_json(raw)
        if result.get("status") == "failed":
            # 一次受限格式修复
            repair = self.agent_runner(  # type: ignore[misc]
                f"下面的输出不是合法 JSON 或缺少 findings。只做格式修复，不新增事实，"
                f"不要改 evidence.quote。只返回 JSON：\n{raw[:12000]}",
                session_id=f"bs-{run['id']}-{dim_id}-repair",
                usage_context={"operation": "breakdown-studio-repair",
                               "object_ref": f"run:{run['id']}"})
            result = self._parse_agent_json(repair)
            result["_model_calls"] = 2
            result["repaired"] = True
        result["dimensionId"] = dim_id
        result.setdefault("missing", [])
        return result

    @staticmethod
    def _parse_agent_json(raw: str) -> dict:
        text = (raw or "").strip()
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
        match = re.search(r"\{[\s\S]*\}", text)
        if not match:
            return {"status": "failed", "findings": [], "missing": [],
                    "error": "Agent 没有返回 JSON"}
        try:
            data = json.loads(match.group(0))
        except ValueError as exc:
            return {"status": "failed", "findings": [], "missing": [],
                    "error": f"Agent 返回的 JSON 无法解析：{exc}"}
        if not isinstance(data, dict):
            return {"status": "failed", "findings": [], "missing": [],
                    "error": "Agent 返回的不是对象"}
        if not isinstance(data.get("findings"), list):
            return {"status": "failed", "findings": [], "missing": [],
                    "error": "Agent 返回缺少 findings 数组"}
        data["status"] = "done"
        return data

    def run_detail(self, run_id: str) -> dict:
        run = self.store.get_run(run_id)
        if not run:
            raise NotFound("运行不存在")
        work = self.store.get_work(run["work_id"])
        items = []
        for item in run.get("items") or []:
            result = item.get("result") or {}
            dim_id = item["dimension_id"]
            items.append({
                **item,
                "runId": item.get("run_id") or run_id,
                "dimensionId": dim_id,
                "label": ((DIMENSION_MAP.get(dim_id) or {}).get("label")
                          or SPECIAL_ITEM_LABELS.get(dim_id, dim_id)),
                "statusLabel": ITEM_STATUS_LABELS.get(item.get("status"), item.get("status")),
                "findings": result.get("findings") or [],
                "missing": result.get("missing") or [],
                "limitations": result.get("limitations") or "",
                "note": result.get("note") or "",
                "repaired": bool(result.get("repaired")),
                "repairs": result.get("repairs") or [],
            })
        findings = self.store.list_findings(run_id)
        finding_payloads = [f["payload"] for f in findings]
        snapshot = run.get("snapshot") or {}
        work_public = self._work_public(work, [], []) if work else None
        snapshot_materials = [
            self._material_public({**m, "work_id": run["work_id"]}, include_text=True)
            for m in snapshot.get("materials") or []
        ]
        settings = run.get("settings") or {}
        engine_info = run.get("engine") or {}
        skill_info = engine_info.get("skill") if isinstance(engine_info.get("skill"), dict) else None
        if not skill_info and settings.get("skill"):
            skill_info = self._skill_info(str(settings.get("skill")), include_disabled=True)
        if not skill_info and settings.get("skill"):
            skill_info = {
                "name": settings.get("skill") or "",
                "displayName": settings.get("skillDisplayName") or settings.get("skill") or "",
                "origin": settings.get("skillOrigin") or "imported",
                "tags": settings.get("skillTags") or [],
                "isDefault": settings.get("skill") == skills_mod.DEFAULT_SKILL_NAME,
            }
        cards_data = cards.build_cards(
            work=work_public,
            items=run.get("items") or [],
            findings=finding_payloads,
            materials=snapshot_materials,
            settings=settings,
            persona=run.get("persona") or "",
            question=run.get("question") or "",
        )
        stored_output = run.get("output") if isinstance(run.get("output"), dict) else {}
        has_stored = bool(
            stored_output.get("sections") or stored_output.get("markdown")
            or stored_output.get("extras") or stored_output.get("available") is not None
        )
        actual_engine = (
            "agent" if (engine_info.get("actual") or {}).get("engine") == "agent"
            or (settings.get("engine") == "agent" and run.get("status") in {"success", "partial"})
            else "local"
        )
        if has_stored:
            generic_result = dict(stored_output)
            if skill_info:
                generic_result["sourceSkill"] = {
                    **(generic_result.get("sourceSkill") or {}), **skill_info,
                }
        else:
            generic_result = result_mod.build_default_result(
                work=work_public,
                cards=cards_data,
                materials=snapshot_materials,
                settings=settings,
                skill=skill_info,
                engine=actual_engine,
            )
            if actual_engine == "agent":
                actual_meta = engine_info.get("actual") or {}
                configured_meta = engine_info.get("configured") or {}
                used_model = actual_meta.get("model") or configured_meta.get("model") or ""
                used_runtime = actual_meta.get("runtime") or configured_meta.get("runtime") or "agent"
                if used_model:
                    generic_result["engine"] = {
                        **(generic_result.get("engine") or {}),
                        "runtime": used_runtime,
                        "provider": actual_meta.get("provider") or configured_meta.get("provider") or "",
                        "model": used_model,
                        "callsModel": True,
                    }
        if actual_engine == "local" and not generic_result.get("fallbackNotice"):
            try:
                agent_info = self.agent_info() or {}
            except Exception:  # noqa: BLE001
                agent_info = {}
            if not agent_info.get("available"):
                generic_result["fallbackNotice"] = (
                    "请先在设置中配置大模型 API Key（无需安装 OpenClaw）；当前没有可用的 Agent 运行时，"
                    "已降级为本地规则分析（零模型、零 Token 消耗）。"
                )
        if skill_info and not generic_result.get("sourceSkill"):
            generic_result["sourceSkill"] = skill_info
        return {
            "run": {
                "id": run["id"],
                "workId": run["work_id"],
                "planId": run.get("plan_id") or "",
                "planVersion": run.get("plan_version") or 0,
                "status": run.get("status") or "",
                "statusLabel": RUN_STATUS_LABELS.get(run.get("status"), run.get("status")),
                "phase": run.get("phase") or "",
                "dimensions": run.get("dimensions") or [],
                "persona": run.get("persona") or "",
                "question": run.get("question") or "",
                "error": run.get("error") or "",
                "createdAt": run.get("created_at"),
                "startedAt": run.get("started_at"),
                "finishedAt": run.get("finished_at"),
                "parentRunId": run.get("parent_run_id") or "",
                "settings": settings,
                "engine": engine_info,
                "usage": run.get("usage") or {},
                "skill": skill_info,
                "executionMode": settings.get("executionMode") or "dimensions",
                "cancelRequested": bool(run.get("cancel_requested")),
            },
            "work": work_public,
            "items": items,
            "findings": finding_payloads,
            "cards": cards_data,
            "result": generic_result,
            "skill": skill_info,
            "prompt": _scrub(run.get("prompt") or ""),
            "snapshotMaterials": snapshot_materials,
            "summary": analysis.summarize_run(items),
            "collectEvents": [self._event_public(e) for e in self.store.list_collect_events(run["work_id"])]
            if work else [],
        }

    def list_runs(self, work_id: str) -> dict:
        runs = [self._run_summary(r) for r in self.store.list_runs(work_id, limit=100)]
        return {"items": runs, "total": len(runs)}

    def cancel_run(self, run_id: str) -> dict:
        run = self.store.cancel_run(run_id)
        return self.run_detail(run["id"])

    def retry_run(self, run_id: str, payload: dict) -> dict:
        source = self.store.get_run(run_id)
        if not source:
            raise NotFound("运行不存在")
        if source.get("status") in {"queued", "running"}:
            raise StudioStoreError("这次运行还在进行，先取消或等它结束")
        source_settings = source.get("settings") or {}
        skill_execution = source_settings.get("executionMode") == "skill"
        if skill_execution:
            requested = ["skill"]
        else:
            requested = ordered([d for d in (payload.get("dimensions")
                                             or [i["dimension_id"] for i in source.get("items") or []
                                                 if i.get("status") in {"failed", "blocked", "cancelled"}])
                                 if isinstance(d, str)])
        if not requested:
            raise StudioStoreError("没有需要重试的维度")
        work_id = source["work_id"]
        if payload.get("useCurrentMaterials"):
            preview_payload = {
                "planId": source.get("plan_id"), "planVersion": source.get("plan_version"),
                "dimensions": requested if not skill_execution else (source.get("dimensions") or []),
                "persona": source.get("persona"),
                "settings": source_settings,
            }
            if skill_execution:
                preview_payload["skill"] = source_settings.get("skill")
            preview = self.preview(work_id, preview_payload)
            materials = self._snapshot_materials(work_id, source.get("persona") or "")
            snapshot = {
                "captured_at": _now(),
                "work": (source.get("snapshot") or {}).get("work") or {},
                "materials": [self._snapshot_material(m) for m in materials],
                "persona": (source.get("snapshot") or {}).get("persona"),
            }
            prompt = preview["prompt"]
            settings = dict(preview["settings"])
            if skill_execution:
                for key in ("skill", "skillOrigin", "skillDisplayName", "skillTags"):
                    if key in source_settings:
                        settings[key] = source_settings[key]
                settings["executionMode"] = "skill"
                settings["skillOrigin"] = source_settings.get("skillOrigin") or "imported"
        else:
            snapshot = source.get("snapshot") or {}
            prompt = source.get("prompt") or ""
            settings = dict(source_settings)
        if not payload.get("keepDebug"):
            settings = {key: value for key, value in settings.items()
                        if key != "debug_fail_dimension"}
        if settings.get("engine") == "agent":
            info = self.agent_info() or {}
            if not info.get("available") or not self.agent_runner:
                if skill_execution:
                    raise StudioStoreError(
                        "请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时），"
                        "无法执行所选爆款拆解 Skill；请改用内置默认 Skill 的本地规则降级分析")
                raise StudioStoreError(
                    "请先在设置中配置大模型 API Key（当前没有可用的 Agent 运行时）；"
                    "也可改用本地规则分析")
        run = self.store.create_run(
            work_id=work_id, plan_id=source.get("plan_id") or "",
            plan_version=source.get("plan_version") or 0, dimensions=requested,
            parent_run_id=run_id, snapshot=snapshot, prompt=prompt,
            persona=source.get("persona") or "", question=source.get("question") or "",
            settings=settings, engine=source.get("engine") or {},
        )
        self._start(run["id"])
        return self.run_detail(run["id"])

    # ------------------------------------------------------------------
    # 版本对比 / 材料影响
    # ------------------------------------------------------------------

    def impact(self, work_id: str, run_id: str) -> dict:
        run = self.store.get_run(run_id)
        if not run:
            return {"affected": [], "changed": [], "added": [], "removed": []}
        snapshot = {m["id"]: m for m in (run.get("snapshot") or {}).get("materials") or []}
        current = {m["id"]: m for m in self.store.list_materials(work_id)
                   if not m.get("excluded") and m.get("kind") != "persona"}
        changed, added, removed = [], [], []
        for mid, now in current.items():
            old = snapshot.get(mid)
            if not old:
                added.append(self._material_public(now))
            elif (old.get("sha256") or "") != (now.get("sha256") or "") \
                    or (old.get("version") or 1) != (now.get("version") or 1):
                changed.append(self._material_public(now))
        for mid, old in snapshot.items():
            if mid not in current:
                removed.append(self._material_public(old))
        changed_kinds = {m["kind"] for m in changed + added + removed}
        affected = []
        for dim in DIMENSIONS:
            if dim["id"] not in (run.get("dimensions") or []):
                continue
            all_kinds = {k for group in dim["required"] + dim["optional"] for k in group}
            if all_kinds & changed_kinds:
                affected.append({"id": dim["id"], "label": dim["label"],
                                 "reason": "材料 " + "、".join(
                                     KIND_LABELS.get(k, k) for k in sorted(all_kinds & changed_kinds)) + " 有变化"})
        return {
            "runId": run_id,
            "affected": affected,
            "changed": changed,
            "added": added,
            "removed": removed,
            "staleFindingCount": len(self.store.list_findings(run_id)) if affected else 0,
        }

    def compare(self, work_id: str, left_id: str, right_id: str) -> dict:
        left = self.store.get_run(left_id)
        right = self.store.get_run(right_id)
        if not left or not right or left["work_id"] != work_id or right["work_id"] != work_id:
            raise NotFound("运行不存在或不属于这条作品")
        left_mats = {m["id"]: m for m in (left.get("snapshot") or {}).get("materials") or []}
        right_mats = {m["id"]: m for m in (right.get("snapshot") or {}).get("materials") or []}
        current_mats = {m["id"]: m for m in self.store.list_materials(work_id)}
        added = [self._material_public(m) for mid, m in right_mats.items() if mid not in left_mats]
        removed = [self._material_public(m) for mid, m in left_mats.items() if mid not in right_mats]
        changed = [self._material_public(m) for mid, m in right_mats.items()
                   if mid in left_mats and (left_mats[mid].get("sha256") != m.get("sha256")
                                            or left_mats[mid].get("version") != m.get("version"))]
        left_findings = self.store.list_findings(left_id)
        right_findings = self.store.list_findings(right_id)

        def sig(row):
            payload = row.get("payload") or {}
            quotes = tuple(sorted((ev.get("quote") or "")[:80] for ev in payload.get("evidence") or []))
            return (row.get("dimension_id"), payload.get("kind"), (payload.get("text") or "")[:160], quotes)

        left_map = {sig(f): f for f in left_findings}
        right_map = {sig(f): f for f in right_findings}
        added_findings = [right_map[k]["payload"] for k in right_map if k not in left_map]
        removed_findings = [left_map[k]["payload"] for k in left_map if k not in right_map]

        def invalid(rows):
            bad = []
            for row in rows:
                payload = row.get("payload") or {}
                for ev in payload.get("evidence") or []:
                    material = current_mats.get(ev.get("materialId"))
                    if not material or (ev.get("quote") or "") not in (material.get("text") or ""):
                        bad.append({"findingId": payload.get("id"),
                                    "dimensionId": row.get("dimension_id"),
                                    "text": (payload.get("text") or "")[:100],
                                    "quote": (ev.get("quote") or "")[:100],
                                    "reason": "当前材料已变化，旧引用无法定位"})
                        break
            return bad

        dims = []
        left_items = {i["dimension_id"]: i for i in left.get("items") or []}
        right_items = {i["dimension_id"]: i for i in right.get("items") or []}
        for dim in DIMENSIONS:
            if dim["id"] not in left_items and dim["id"] not in right_items:
                continue
            li = left_items.get(dim["id"]) or {}
            ri = right_items.get(dim["id"]) or {}
            dims.append({
                "id": dim["id"], "label": dim["label"],
                "leftStatus": li.get("status") or "missing",
                "rightStatus": ri.get("status") or "missing",
                "leftFindings": len((li.get("result") or {}).get("findings") or []),
                "rightFindings": len((ri.get("result") or {}).get("findings") or []),
            })
        return {
            "left": self._run_summary(left),
            "right": self._run_summary(right),
            "materials": {"added": added, "removed": removed, "changed": changed},
            "findings": {"added": added_findings, "removed": removed_findings},
            "dimensions": dims,
            "invalidCitations": {"left": invalid(left_findings), "right": invalid(right_findings)},
            "summary": {
                "addedMaterials": len(added),
                "removedMaterials": len(removed),
                "changedMaterials": len(changed),
                "addedFindings": len(added_findings),
                "removedFindings": len(removed_findings),
            },
        }

    # ------------------------------------------------------------------
    # 成果流转 / 导出
    # ------------------------------------------------------------------

    def export_finding(self, run_id: str, payload: dict) -> dict:
        if payload.get("idea_id") and not (payload.get("finding_id") or payload.get("findingId")):
            return self.export_card_idea(run_id, payload)
        run = self.store.get_run(run_id)
        if not run:
            raise NotFound("运行不存在")
        if run.get("status") in {"queued", "running"}:
            raise StudioStoreError("这次运行还没结束，暂时不能转存")
        finding_id = str(payload.get("finding_id") or payload.get("findingId") or "")
        finding = self.store.get_finding(finding_id)
        if not finding or finding["run_id"] != run_id:
            raise NotFound("发现不存在或不属于这次运行")
        target = str(payload.get("target") or "ideas")
        if target not in TARGET_SUPPORT:
            raise StudioStoreError("未知的转存目标")
        work = self.store.get_work(run["work_id"]) or {}
        item = next((i for i in run.get("items") or []
                     if i["dimension_id"] == finding["dimension_id"]), {})
        payload_data = finding.get("payload") or {}
        topic = payload_data.get("topic") or {}
        title = _clean(payload.get("title") or topic.get("title") or payload_data.get("text") or "", 300)
        angle = topic.get("angle") or payload_data.get("explanation") or ""
        source_quote = topic.get("sourceQuote") or next(
            (ev.get("quote") for ev in payload_data.get("evidence") or []), "")
        note = _clean(payload.get("note") or "", 4000)
        backlink = f"#/breakdown/work/{run['work_id']}/run/{run_id}"
        if not note:
            note_parts = []
            if angle:
                note_parts.append(f"角度：{angle}")
            if source_quote:
                note_parts.append(f"依据：「{source_quote[:160]}」")
            if work.get("url"):
                note_parts.append(f"来源：{work['url']}")
            note_parts.append(f"来自爆款拆解运行 {run_id}")
            note_parts.append(f"回链：{backlink}")
            note = "\n".join(note_parts)
        # 无论用户怎么改备注，出处和回链都要在：否则从选题库回不到报告。
        if work.get("url") and "来源：" not in note:
            note = (note + f"\n来源：{work['url']}")[:4000]
        if "回链：" not in note:
            note = (note + f"\n回链：{backlink}")[:4000]
        export_payload = {
            "title": title,
            "note": note,
            "target": target,
            "workId": work.get("id"),
            "runId": run_id,
            "findingId": finding_id,
            "dimensionId": finding["dimension_id"],
            "dimensionLabel": (DIMENSION_MAP.get(finding["dimension_id"]) or {}).get("label", ""),
            "sourceUrl": work.get("url") or "",
            "sourceTitle": work.get("title") or "",
            "sourceQuote": source_quote,
            "angle": angle,
            "backlink": backlink,
            "runStatus": run.get("status"),
            "engine": run.get("engine") or {},
            "createdAt": _now(),
        }
        source_key = f"bs:{run_id}:{finding_id}:{target}:{_sha(title)}"
        export, created = self.store.create_export(
            run_id=run_id, work_id=run["work_id"], finding_id=finding_id, target=target,
            payload=export_payload, source_key=source_key,
            idempotency_key=str(payload.get("idempotency_key") or ""),
        )
        if not created and export.get("status") == "delivered":
            return {**self._export_public(export), "already": True}
        if not TARGET_SUPPORT[target]["delivered"]:
            export = self.store.update_export(
                export["id"], status="pending_transfer",
                error=f"{TARGET_SUPPORT[target]['label']}还没有写入接口；已放入待转存清单")
            return {**self._export_public(export), "already": False,
                    "message": f"尚未送达{TARGET_SUPPORT[target]['label']}，已加入待转存清单"}
        if target == "ideas":
            try:
                idea_id = self._write_idea(export_payload, source_key)
            except Exception as exc:  # noqa: BLE001
                export = self.store.update_export(export["id"], status="failed",
                                                  error=f"写入选题库失败：{exc}")
                return {**self._export_public(export), "already": False,
                        "message": "写入失败，输入已保留，可重试"}
            export = self.store.update_export(export["id"], status="delivered",
                                              target_id=idea_id, error="")
            return {**self._export_public(export), "already": False,
                    "message": "已写入选题库", "ideaId": idea_id,
                    "openHref": "#/ideas"}
        return self._export_public(export)

    def _write_idea(self, payload: dict, source_key: str = "") -> str:
        if self.ideas_read is None or self.ideas_write is None:
            raise StudioStoreError("当前运行环境没有接通选题库")
        with self.ideas_lock:
            ideas = self.ideas_read()
            if source_key:
                for existing in ideas:
                    if existing.get("source_key") == source_key:
                        return existing.get("id") or ""
            now = int(time.time())
            pending = [i for i in ideas if i.get("status") == "pending"]
            idea = {
                "id": uuid.uuid4().hex[:12],
                "title": payload["title"][:200],
                "note": payload["note"][:4000],
                "source": "爆款拆解",
                "source_url": payload.get("sourceUrl") or "",
                "status": "pending",
                "created": now,
                "updated": now,
                "position": min((float(i.get("position") or 0) for i in pending), default=0.0) - 1.0,
                "scheduled": "",
                "schedule_id": "",
                "source_key": source_key,
                # 新拆解入口同样没有项目上下文：进待整理，不猜归属。
                "project_id": "",
                "series_id": "",
                "revision": 1,
            }
            ideas.append(idea)
            self.ideas_write(ideas)
            return idea["id"]

    def retry_export(self, export_id: str) -> dict:
        export = self.store.get_export(export_id)
        if not export:
            raise NotFound("转存记录不存在")
        if export.get("status") == "delivered":
            return {**self._export_public(export), "already": True}
        target = export["target"]
        if target != "ideas":
            if target not in TARGET_SUPPORT:
                label = LEGACY_TARGET_LABELS.get(target) or target
                return {**self._export_public(export),
                        "message": f"目标「{label}」已下线，历史记录仅保留只读存档"}
            return {**self._export_public(export),
                    "message": f"目标「{TARGET_SUPPORT[target]['label']}」仍不可写，继续保留在待转存"}
        try:
            idea_id = self._write_idea(export["payload"], export.get("source_key") or "")
        except Exception as exc:  # noqa: BLE001
            updated = self.store.update_export(export_id, status="failed",
                                               error=f"写入选题库失败：{exc}")
            return self._export_public(updated)
        updated = self.store.update_export(export_id, status="delivered", target_id=idea_id,
                                           error="")
        return {**self._export_public(updated), "ideaId": idea_id}

    def list_exports(self, work_id: str | None = None) -> dict:
        rows = self.store.list_exports(work_id=work_id) if work_id else self.store.list_exports()
        return {"items": [self._export_public(row) for row in rows]}

    def export_card_idea(self, run_id: str, payload: dict) -> dict:
        """一键把四块结论里的「可复用 idea」送入选题库（幂等）。"""
        run = self.store.get_run(run_id)
        if not run:
            raise NotFound("运行不存在")
        if run.get("status") in {"queued", "running"}:
            raise StudioStoreError("这次运行还没结束，暂时不能转存")
        work = self.store.get_work(run["work_id"]) or {}
        detail = self.run_detail(run_id)
        result_ideas = ((detail.get("result") or {}).get("extras") or {}).get("ideas") or []
        legacy_ideas = (detail.get("cards") or {}).get("ideas") or []
        idea_rows = [*result_ideas, *legacy_ideas]
        idea_id = str(payload.get("idea_id") or payload.get("ideaId") or payload.get("id") or "")
        finding_ref = str(payload.get("finding_id") or payload.get("findingId") or "")
        idea = next((row for row in idea_rows if row.get("id") == idea_id), None)
        if idea is None and finding_ref:
            idea = next((row for row in idea_rows
                         if row.get("findingId") == finding_ref), None)
        if idea is None and idea_id:
            # 兼容外部 Skill 只给标题/角度而前端返回自定义 id 的情况
            idea = next((row for row in result_ideas
                         if str(row.get("title") or "") == str(payload.get("title") or "")), None)
        if idea is not None:
            idea_id = idea.get("id") or idea_id
        if not idea:
            raise NotFound("这条可复用 idea 不存在或不属于这次运行")
        title = _clean(payload.get("title") or idea.get("title") or "", 300)
        if not title.strip():
            raise StudioStoreError("选题标题不能为空")
        backlink = f"#/breakdown/work/{run['work_id']}/run/{run_id}"
        note = _clean(payload.get("note") or "", 4000)
        if not note:
            parts = []
            if idea.get("angle"):
                parts.append(f"角度：{idea['angle']}")
            if idea.get("sourceQuote"):
                parts.append(f"依据：「{str(idea['sourceQuote'])[:160]}」")
            if idea.get("risk"):
                parts.append(f"风险：{idea['risk']}")
            if work.get("url"):
                parts.append(f"来源：{work['url']}")
            parts.append(f"来自爆款拆解运行 {run_id}")
            parts.append(f"回链：{backlink}")
            note = "\n".join(parts)
        if work.get("url") and "来源：" not in note:
            note = (note + f"\n来源：{work['url']}")[:4000]
        if "回链：" not in note:
            note = (note + f"\n回链：{backlink}")[:4000]
        export_payload = {
            "title": title,
            "note": note,
            "target": "ideas",
            "workId": work.get("id"),
            "runId": run_id,
            "findingId": idea.get("findingId") or "",
            "cardIdeaId": idea_id,
            "dimensionId": "topics",
            "dimensionLabel": "选题衍生",
            "sourceUrl": work.get("url") or "",
            "sourceTitle": work.get("title") or "",
            "sourceQuote": idea.get("sourceQuote") or "",
            "angle": idea.get("angle") or "",
            "backlink": backlink,
            "runStatus": run.get("status"),
            "engine": run.get("engine") or {},
            "createdAt": _now(),
        }
        source_key = f"bs-idea:{run_id}:{idea_id}:{_sha(title)}"
        export, created = self.store.create_export(
            run_id=run_id, work_id=run["work_id"], finding_id=idea.get("findingId") or "",
            target="ideas", payload=export_payload, source_key=source_key,
            idempotency_key=str(payload.get("idempotency_key") or ""),
        )
        if not created and export.get("status") == "delivered":
            return {**self._export_public(export), "already": True}
        try:
            written_id = self._write_idea(export_payload, source_key)
        except Exception as exc:  # noqa: BLE001
            export = self.store.update_export(export["id"], status="failed",
                                              error=f"写入选题库失败：{exc}")
            return {**self._export_public(export), "already": False,
                    "message": "写入失败，输入已保留，可重试"}
        export = self.store.update_export(export["id"], status="delivered",
                                          target_id=written_id, error="")
        return {**self._export_public(export), "already": False,
                "message": "已写入选题库", "ideaId": written_id, "openHref": "#/ideas"}

    def export_markdown(self, work_id: str, run_id: str) -> dict:
        run = self.store.get_run(run_id)
        if not run:
            raise NotFound("运行不存在")
        work = self.store.get_work(work_id) or {}
        findings = self.store.list_findings(run_id)
        detail = self.run_detail(run_id)
        generic_result = detail.get("result") or {}
        skill_info = detail.get("skill") or generic_result.get("sourceSkill") or {}
        lines = [
            f"# 拆解报告：{work.get('title') or '未命名作品'}",
            "",
            f"- 平台：{work.get('platform') or '未提供'}",
            f"- 原文：{work.get('url') or '未提供'}",
            f"- 运行：{run_id}（方案 v{run.get('plan_version') or 0}）",
            f"- 引擎：{(run.get('engine') or {}).get('id', 'unknown')}",
        ]
        if skill_info.get("name"):
            lines.append(f"- Skill：{skill_info.get('displayName') or skill_info['name']}（{skill_info['name']}）")
        lines += [
            f"- 时间：{time.strftime('%Y-%m-%d %H:%M', time.localtime(run.get('created_at') or _now()))}",
        ]
        sections = generic_result.get("sections") or []
        for section in sections:
            lines += ["", f"## {section.get('title') or '拆解结果'}", ""]
            if section.get("markdown"):
                lines.append(str(section["markdown"]))
        if not sections and generic_result.get("markdown"):
            lines += ["", str(generic_result["markdown"])]
        lines += ["", "## 详细分析 / 证据池", "", "### 执行记录"]
        for item in run.get("items") or []:
            result = item.get("result") or {}
            label = ((DIMENSION_MAP.get(item["dimension_id"]) or {}).get("label")
                     or SPECIAL_ITEM_LABELS.get(item["dimension_id"], item["dimension_id"]))
            lines.append(f"- {label}：{ITEM_STATUS_LABELS.get(item.get('status'), item.get('status'))}"
                         f"（{len(result.get('findings') or [])} 条发现）")
            if result.get("missing"):
                lines.append(f"  - 缺：{'、'.join(result['missing'])}")
        lines += ["", "### 发现"]
        for finding in findings:
            payload = finding.get("payload") or {}
            label = (DIMENSION_MAP.get(finding["dimension_id"]) or {}).get("label", "")
            kind = {"fact": "事实", "interpretation": "分析判断",
                    "hypothesis": "待验证假设（局限）", "method": "可复用方法"}.get(payload.get("kind"), "")
            lines.append(f"#### [{label}] {kind}：{payload.get('text')}")
            for ev in payload.get("evidence") or []:
                locator = ev.get("locator") or {}
                loc = []
                if "imageIndex" in locator:
                    loc.append(f"第 {int(locator['imageIndex']) + 1} 张图")
                if "timecode" in locator:
                    loc.append(f"{float(locator['timecode']):.1f}s")
                if "commentId" in locator:
                    loc.append(f"评论 {locator['commentId']}")
                lines.append(f"- 依据：{locator and ('（' + '，'.join(loc) + '）') or ''}"
                             f"「{ev.get('quote')}」")
            if payload.get("explanation"):
                lines.append(f"- 解释：{payload['explanation']}")
            if payload.get("limitations"):
                lines.append(f"- 限制：{payload['limitations']}")
            if payload.get("method"):
                lines.append(f"- 方法：{payload['method']}")
            lines.append("")
        return {
            "markdown": "\n".join(lines),
            "filename": f"拆解报告-{(work.get('title') or '未命名')[:20]}-{run_id[-6:]}.md",
        }

    # ------------------------------------------------------------------
    # 序列化
    # ------------------------------------------------------------------

    def _work_public(self, work: dict, materials: list[dict], runs: list[dict],
                     latest_full: dict | None = None) -> dict:
        title = work.get("title") or ""
        if not title:
            platform = work.get("platform") or "未知平台"
            date = time.strftime("%m-%d", time.localtime(work.get("created_at") or _now()))
            title = f"{platform}作品 · {date}"
        latest = latest_full or (runs[0] if runs else None)
        return {
            "id": work["id"],
            "title": title,
            "rawTitle": work.get("title") or "",
            "platform": work.get("platform") or "",
            "form": work.get("form") or "",
            "author": work.get("author") or "",
            "url": work.get("url") or "",
            "note": work.get("note") or "",
            "persona": work.get("persona") or "",
            "labels": work.get("labels") or [],
            "status": work.get("status") or "draft",
            "createdAt": work.get("created_at"),
            "updatedAt": work.get("updated_at"),
            "revision": work.get("revision") or 1,
            "latestRunId": latest["id"] if latest else "",
            "stateLabel": self._state_label(materials, latest),
            "scopeLabel": self._scope_label(materials, latest),
        }

    def _state_label(self, materials: list[dict], latest: dict | None) -> str:
        if latest:
            status = latest.get("status")
            if status in {"queued", "running"}:
                return "分析中"
            if status == "partial":
                return "部分成功"
            if status == "failed":
                return "执行失败"
            if status == "cancelled":
                return "已取消"
            if status == "interrupted":
                return "已中断"
            if status == "success":
                return "已完成"
        title = next((m for m in materials if m["kind"] == "title" and (m.get("text") or "").strip()), None)
        body = next((m for m in materials if m["kind"] == "body"), None)
        if title and body and body.get("status") in {"restricted", "unavailable", "failed"}:
            return "待补正文"
        if title:
            return "待分析"
        return "待补料"

    def _scope_label(self, materials: list[dict], latest: dict | None) -> str:
        kinds = {m["kind"] for m in materials if (m.get("text") or "").strip()
                 or m["kind"] in {"image", "video", "cover"}}
        if "video" in kinds:
            scope = "视频"
        elif "image" in kinds or "cover" in kinds:
            scope = "图文"
        elif "body" in kinds:
            scope = "纯文字"
        elif "title" in kinds:
            scope = "仅标题"
        else:
            scope = "无内容"
        if not latest:
            return f"{scope} · 待分析"
        items = latest.get("items") or []
        done = sum(1 for i in items if i.get("status") == "done")
        blocked = sum(1 for i in items if i.get("status") == "blocked")
        failed = sum(1 for i in items if i.get("status") == "failed")
        if blocked and not done and not failed:
            return f"{scope} · 缺材料"
        # 只按真正进入执行的范围算成功项：被材料挡下的维度单独提示，不算失败
        attempted = done + failed
        suffix = f" · {blocked} 项缺材料" if blocked else ""
        if failed:
            return f"{scope} · {done}/{attempted} 成功{suffix}"
        return f"{scope} · {done}/{attempted or 1} 已分析{suffix}"

    def _coverage(self, materials: list[dict], latest: dict | None) -> dict:
        kinds = {m["kind"] for m in materials}
        items = (latest or {}).get("items") or []
        return {
            "title": "title" in kinds,
            "body": "body" in kinds,
            "cover": "cover" in kinds,
            "images": len([m for m in materials if m["kind"] == "image"]),
            "video": "video" in kinds,
            "comments": "comments" in kinds,
            "metrics": "metrics" in kinds,
            "persona": "persona" in kinds,
            "runDone": sum(1 for i in items if i.get("status") == "done"),
            "runTotal": len(items),
        }

    def _material_public(self, material: dict, include_text: bool = True) -> dict:
        kind = material.get("kind") or ""
        meta = material.get("meta") or {}
        work_id = material.get("work_id") or ""
        out = {
            "id": material["id"],
            "workId": work_id,
            "slot": material.get("slot") or "",
            "kind": kind,
            "label": KIND_LABELS.get(kind, kind),
            "source": material.get("source") or "",
            "sourceLabel": SOURCE_LABELS.get(material.get("source") or "", material.get("source") or ""),
            "status": material.get("status") or "",
            "statusLabel": STATUS_LABELS.get(material.get("status") or "", material.get("status") or ""),
            "title": material.get("title") or "",
            "text": (material.get("text") or "") if include_text else "",
            "textChars": len(material.get("text") or ""),
            "meta": meta,
            "version": material.get("version") or 1,
            "excluded": bool(material.get("excluded")),
            "confirmed": bool(material.get("confirmed")),
            "createdAt": material.get("created_at"),
            "updatedAt": material.get("updated_at"),
        }
        if kind in {"image", "cover", "video"} and meta.get("path") and work_id:
            path = Path(meta["path"])
            out["url"] = f"/api/breakdown-studio/assets/{work_id}/{path.name}"
        if kind == "video":
            out["frames"] = [
                {**frame,
                 "url": f"/api/breakdown-studio/assets/{work_id}/"
                        f"{frame.get('rel') or Path(frame.get('path', '')).name}"}
                for frame in meta.get("frames") or [] if frame.get("path")
            ]
        return out

    @staticmethod
    def _snapshot_material(material: dict) -> dict:
        return {
            "id": material["id"], "slot": material.get("slot") or "",
            "kind": material.get("kind") or "", "source": material.get("source") or "",
            "status": material.get("status") or "", "title": material.get("title") or "",
            "text": material.get("text") or "", "meta": material.get("meta") or {},
            "sha256": material.get("sha256") or "", "version": material.get("version") or 1,
            "excluded": bool(material.get("excluded")), "confirmed": bool(material.get("confirmed")),
        }

    def _missing_rows(self, materials: list[dict]) -> list[dict]:
        present = {m["kind"]: m for m in materials if not m.get("excluded")}
        rows = []

        def add(kind: str, label: str, status: str, reason: str, action: str, optional: bool = False):
            rows.append({"kind": kind, "label": label, "status": status, "reason": reason,
                         "action": action, "optional": optional})

        title = present.get("title")
        if not title or not (title.get("text") or "").strip():
            add("title", "标题", "missing", "还没有标题", "粘贴标题或分享文本", optional=False)
        body = present.get("body")
        if not body:
            add("body", "正文", "missing", "还没有正文", "粘贴正文；只有标题时也可以先分析标题", optional=False)
        elif body.get("status") in {"restricted", "unavailable", "failed"}:
            add("body", "正文", body.get("status"), (body.get("meta") or {}).get("reason") or "正文不可读",
                "粘贴正文，或仅分析标题", optional=False)
        elif body.get("status") == "partial":
            add("body", "正文", "partial", (body.get("meta") or {}).get("reason") or "正文可能不完整",
                "校对/补全正文", optional=False)
        if not any(m["kind"] in {"cover", "image", "video"} for m in materials):
            add("cover", "封面/图组", "missing", "还没有封面、图片或视频",
                "上传封面、截图或视频", optional=True)
        if "comments" not in present:
            add("comments", "评论样本", "missing", "还没有评论样本", "粘贴评论；缺评论时只分析作品本身", optional=True)
        if "metrics" not in present:
            add("metrics", "互动数据", "missing", "还没有指标", "填入播放/点赞等数据；无可比基线不判定爆款", optional=True)
        if "persona" not in present:
            add("persona", "画像", "missing", "还没有选择画像", "在分析设置里选择画像，用于账号适配", optional=True)
        return rows

    def _run_summary(self, run: dict | None) -> dict | None:
        if not run:
            return None
        items = run.get("items") or []
        summary = analysis.summarize_run(items)
        return {
            "id": run["id"],
            "workId": run["work_id"],
            "planId": run.get("plan_id") or "",
            "planVersion": run.get("plan_version") or 0,
            "status": run.get("status") or "",
            "statusLabel": RUN_STATUS_LABELS.get(run.get("status"), run.get("status")),
            "phase": run.get("phase") or "",
            "dimensions": run.get("dimensions") or [],
            "createdAt": run.get("created_at"),
            "startedAt": run.get("started_at"),
            "finishedAt": run.get("finished_at"),
            "parentRunId": run.get("parent_run_id") or "",
            "error": run.get("error") or "",
            "engine": run.get("engine") or {},
            "usage": run.get("usage") or {},
            "summary": summary,
        }

    def _event_public(self, event: dict) -> dict:
        return {
            "id": event["id"],
            "url": event.get("url") or "",
            "status": event.get("status") or "",
            "attempts": event.get("attempts") or 0,
            "httpStatus": event.get("http_status") or 0,
            "bytes": event.get("bytes") or 0,
            "finalUrl": event.get("final_url") or "",
            "reason": event.get("reason") or "",
            "createdAt": event.get("created_at"),
            "source": (event.get("detail") or {}).get("source") or "",
        }

    def _plan_public(self, plan: dict) -> dict:
        return {
            "id": plan["id"],
            "name": plan["name"],
            "kind": plan["kind"],
            "description": plan.get("description") or "",
            "form": plan.get("form") or "any",
            "dimensions": plan.get("dimensions") or [],
            "prompt": plan.get("prompt") or "",
            "settings": plan.get("settings") or {},
            "archived": bool(plan.get("archived")),
            "isDefault": bool(plan.get("is_default")),
            "basePlanId": plan.get("base_plan_id") or "",
            "version": plan.get("version") or 1,
            "revision": plan.get("revision") or 1,
            "createdAt": plan.get("created_at"),
            "updatedAt": plan.get("updated_at"),
        }

    def _export_public(self, export: dict) -> dict:
        payload = export.get("payload") or {}
        return {
            "id": export["id"],
            "runId": export.get("run_id") or "",
            "workId": export.get("work_id") or "",
            "findingId": export.get("finding_id") or "",
            "target": export.get("target") or "",
            "targetLabel": (
                (TARGET_SUPPORT.get(export.get("target") or "") or {}).get("label")
                or LEGACY_TARGET_LABELS.get(export.get("target") or "", "")
            ),
            "status": export.get("status") or "",
            "targetId": export.get("target_id") or "",
            "error": export.get("error") or "",
            "payload": payload,
            "title": payload.get("title") or "",
            "note": payload.get("note") or "",
            "backlink": payload.get("backlink") or "",
            "createdAt": export.get("created_at"),
        }


# ---------------------------------------------------------------------------
# 单例（供 web/app.py 使用；测试可自行构造 StudioService）
# ---------------------------------------------------------------------------

_SERVICES: dict[str, StudioService] = {}
_SERVICE_LOCK = threading.Lock()


def get_service(**kwargs) -> StudioService:
    key = str(Path(kwargs.get("root") or os.environ.get("FOLLVKIT_BREAKDOWN_STUDIO_DIR")
                   or DEFAULT_ROOT).resolve())
    with _SERVICE_LOCK:
        if key not in _SERVICES:
            _SERVICES[key] = StudioService(**kwargs)
        return _SERVICES[key]


def reset_service() -> None:
    with _SERVICE_LOCK:
        _SERVICES.clear()
