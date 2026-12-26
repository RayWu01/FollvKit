"""RI-017 二期：按创作环节发现 Skill 与上下文执行引擎。

设计原则（轻量级底盘 + 可自由插拔 Skill 工具箱）：
- 不做独立编排器，也不做全自动流水线；只按创作/发布环节列出已启用的内置与
  受管（``~/.follvkit/skills/``）Skill，供创作者在内容编辑页与发布前按需点用。
- 发现阶段只读取 ``SKILL.md`` / ``FollvKit-META.md`` / 清单文本，绝不执行外部脚本。
- 执行阶段要求显式 ``confirm_ai=True``，无 Agent 运行时明确降级并提示，绝不静默失败；
  每次执行（成功/降级/失败）均写入对应内容的 ``skillRuns`` 便于回查。
"""
from __future__ import annotations

import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping

from follvkit import skill_library, skill_llm_runner, skill_registry
from follvkit.breakdown_studio import result as result_mod
from follvkit.breakdown_studio import skills as breakdown_skills_mod

STAGES: tuple[dict[str, str], ...] = (
    {"key": "create", "label": "写作起稿", "description": "起草初稿、多平台改编与视频脚本"},
    {"key": "polish", "label": "润色打磨", "description": "去 AI 味、表达润色、人设核对与评分"},
    {"key": "title", "label": "标题钩子", "description": "开头钩子、爆款标题与平台搜索词优化"},
    {"key": "card", "label": "卡片配图", "description": "小红书卡组、金句卡、海报与排版"},
    {"key": "compliance", "label": "合规审核", "description": "发布前风险点、敏感词、广告法与平台红线检查"},
)
STAGE_KEYS = tuple(item["key"] for item in STAGES)
STAGE_META = {item["key"]: item for item in STAGES}

# 常用内置 Skill 的中文展示名（与前端 skillDisplayNames.ts 保持一致）
DISPLAY_NAMES: dict[str, str] = {
    "xhs-note-creator": "小红书图文总入口",
    "social-content": "通用社媒文案",
    "copywriting": "营销 / 带货文案",
    "skill-wewrite": "公众号全流程（WeWrite）",
    "skill-content-repurposing": "多平台改编",
    "video-script": "视频脚本",
    "skill-article-outline": "长文大纲",
    "skill-zhihu-answer": "知乎回答",
    "video-to-article": "视频转图文",
    "auto-short-video": "一句话出片",
    "text-polisher": "润色 / 去AI味",
    "skill-persona-check": "人设一致性",
    "skill-post-scorer": "互动潜力评分",
    "skill-voice-builder": "声音画像",
    "skill-hook-generator": "开头钩子",
    "skill-seo-quality": "搜索流量优化",
    "card-xiaohongshu": "小红书卡组",
    "card-quote": "金句卡 / 数据卡",
    "poster-hero": "竖版海报",
    "gzh-design": "公众号排版",
    "card-design": "卡片视觉系统",
    "infographic": "信息图（含GIF）",
    "ai-image-gen": "AI 生图",
    "meme-generator": "表情包",
    "skill-compliance-review": "合规审核",
    "skill-quality-gate": "质量关",
    "skill-risk-scanner": "版权 / 原创风险",
    "skill-publish-checklist": "发布前检查",
}

# 内置 Skill 的显式阶段映射：(stages, recommended_stages, default_stages)
BUILTIN_STAGE_RULES: dict[str, tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]]] = {
    "xhs-note-creator": (("create",), ("create",), ("create",)),
    "social-content": (("create",), ("create",), ()),
    "copywriting": (("create",), ("create",), ()),
    "skill-wewrite": (("create",), ("create",), ()),
    "skill-content-repurposing": (("create",), ("create",), ()),
    "video-script": (("create",), (), ()),
    "skill-article-outline": (("create",), (), ()),
    "skill-zhihu-answer": (("create",), (), ()),
    "video-to-article": (("create",), (), ()),
    "auto-short-video": (("create",), (), ()),
    "text-polisher": (("polish",), ("polish",), ("polish",)),
    "skill-persona-check": (("polish", "compliance"), ("polish", "compliance"), ()),
    "skill-post-scorer": (("polish",), ("polish",), ()),
    "skill-voice-builder": (("polish",), (), ()),
    "skill-hook-generator": (("title",), ("title",), ("title",)),
    "skill-seo-quality": (("title",), ("title",), ()),
    "card-xiaohongshu": (("card",), ("card",), ("card",)),
    "card-quote": (("card",), ("card",), ()),
    "poster-hero": (("card",), ("card",), ()),
    "gzh-design": (("card",), ("card",), ()),
    "card-design": (("card",), (), ()),
    "infographic": (("card",), (), ()),
    "ai-image-gen": (("card",), (), ()),
    "meme-generator": (("card",), (), ()),
    "skill-compliance-review": (("compliance",), ("compliance",), ("compliance",)),
    "skill-quality-gate": (("compliance",), ("compliance",), ()),
    "skill-risk-scanner": (("compliance",), ("compliance",), ()),
    "skill-publish-checklist": (("compliance",), ("compliance",), ()),
}

# 用于识别新导入/自建 Skill 所属创作阶段的关键词（同时兼容 tags / 名称 / 简介）
STAGE_KEYWORDS: dict[str, tuple[str, ...]] = {
    "compliance": (
        "compliance", "audit", "risk", "quality-gate", "checklist", "review",
        "合规", "审核", "风控", "敏感词", "违规", "极限词", "广告法", "质检", "发布前检查",
    ),
    "title": (
        "title", "hook", "headline", "seo", "opening",
        "标题", "钩子", "开头", "搜索词", "关键词", "爆款标题",
    ),
    "polish": (
        "polish", "rewrite", "proofread", "tone", "persona", "scorer", "score",
        "润色", "打磨", "去ai", "去 ai", "口吻", "改写", "人设", "校对", "评分",
    ),
    "card": (
        "card", "poster", "cover", "design", "layout", "visual", "infographic", "image", "meme",
        "卡片", "海报", "封面", "排版", "配图", "视觉", "信息图", "生图",
    ),
    "create": (
        "create", "write", "writing", "copy", "copywriting", "draft", "article", "note", "script", "content",
        "写作", "起稿", "文案", "笔记", "文章", "脚本", "创作", "改编", "成稿",
    ),
}

PLATFORM_LABELS: dict[str, str] = {
    "xiaohongshu": "小红书",
    "douyin": "抖音",
    "kuaishou": "快手",
    "weixin-channels": "微信视频号",
    "wechat-oa": "微信公众号",
    "zhihu": "知乎",
    "juejin": "掘金",
    "bilibili": "B站",
    "toutiao": "今日头条",
    "twitter-x": "X / Twitter",
}

# 本地降级合规规则扫描词表（零模型、明确标注仅作降级兜底）
_LOCAL_ABSOLUTE_TERMS = (
    "第一", "唯一", "国家级", "世界级", "最高级", "最佳", "顶级", "极品",
    "100%", "绝对安全", "绝对有效", "零风险", "永久有效", "根治", "包治百病",
    "稳赚不赔", "保本保息", "全网最低", "史上最强", "必火", "立竿见影",
)
_LOCAL_DIVERSION_TERMS = (
    "加微信", "加我微信", "加微", "加v", "加V", "vx", "VX", "私信领",
    "扫码进群", "二维码进群", "主页加我", "评论区扣", "点击链接购买",
)


class ContentSkillError(ValueError):
    """可映射为 4xx 的结构化错误。"""

    def __init__(self, message: str, *, status_code: int = 400, code: str = "error") -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


def _normalize_stage(stage: str | None) -> str:
    raw = (stage or "all").strip().lower()
    if raw in ("", "all", "content", "editor"):
        return "all"
    if raw in STAGE_META:
        return raw
    raise ContentSkillError(
        f"不支持的阶段「{stage}」，可选值：all / {' / '.join(STAGE_KEYS)}",
        status_code=400,
        code="invalid_stage",
    )


def _read_text(path: Path, limit: int = 256 * 1024) -> str:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return ""


def _tags_for_directory(directory: Path) -> set[str]:
    return breakdown_skills_mod._tags_for_directory(directory)  # noqa: SLF001


def _entry_tags(record: dict, manifest_entry: dict | None) -> set[str]:
    return breakdown_skills_mod._entry_tags_from_record(record, manifest_entry)  # noqa: SLF001


def _infer_stages(name: str, description: str, layer: str, tags: set[str], *,
                  is_managed: bool) -> list[str]:
    """按 tags、名称、简介与 layer 推导所属创作阶段。"""
    matched: list[str] = []
    name_and_tags = f"{(name or '').lower()} {' '.join(sorted(tags))}"
    haystack = f"{name_and_tags} {(description or '').lower()}"
    for stage_key in STAGE_KEYS:
        keywords = STAGE_KEYWORDS[stage_key]
        # 内置未登记技能匹配 compliance 时，要求名称或标签明确指向合规审核，
        # 避免仅在简介里顺带提到「合规」的策划类技能（如选题评估）误入发布前审核列表。
        target = haystack if (is_managed or stage_key != "compliance") else name_and_tags
        if any(token in target for token in keywords):
            matched.append(stage_key)
    if matched:
        return matched
    if is_managed:
        # 新导入/自建受管技能即使没写阶段标签，也自动出现在内容编辑页里（不隐身）
        if layer == "publish":
            return ["compliance", "create"]
        return ["create"]
    return []


def _format_skill_item(
    *,
    name: str,
    origin: str,
    enabled: bool,
    draft: bool,
    layer: str,
    description: str,
    stages: list[str],
    recommended_stages: set[str],
    default_stages: set[str],
    requested_stage: str,
    tags: set[str],
    version: Any = None,
    license_value: Any = None,
    source: dict | None = None,
) -> dict[str, Any]:
    primary_stage = (
        requested_stage
        if requested_stage in stages
        else (stages[0] if stages else "create")
    )
    if requested_stage == "all":
        recommended = bool(recommended_stages)
        is_default = bool(default_stages)
    else:
        recommended = requested_stage in recommended_stages
        is_default = requested_stage in default_stages
    return {
        "name": name,
        "displayName": DISPLAY_NAMES.get(name, name),
        "description": (description or "").strip(),
        "origin": origin,
        "enabled": bool(enabled),
        "draft": bool(draft),
        "layer": layer or "general",
        "stages": list(stages),
        "primaryStage": primary_stage,
        "recommended": recommended,
        "isDefault": is_default,
        "tags": sorted(tags),
        "version": version,
        "license": license_value,
        "source": source or {"type": origin, "value": name},
        "requiresAgent": True,
    }


def discover_stage_skills(
    stage: str | None = "all",
    *,
    root: Path | str | None = None,
    platform: str = "",
    query: str = "",
    include_disabled: bool = False,
) -> list[dict[str, Any]]:
    """按创作环节发现已启用的内置与受管目录 Skill。"""
    requested = _normalize_stage(stage)
    base = Path(root if root is not None else skill_registry.PROJECT_ROOT)
    rows: list[dict[str, Any]] = []

    added_manifest: dict[str, Any] = {}
    try:
        raw_manifest = skill_library.manifest(base)
        if isinstance(raw_manifest.get("added"), dict):
            added_manifest = raw_manifest["added"]
    except skill_library.LibraryError:
        added_manifest = {}

    for record in skill_registry.list_builtin(base):
        if not include_disabled and not record.get("enabled"):
            continue
        name = str(record.get("name") or "")
        if not name:
            continue
        directory = base / "skills" / "builtin" / name
        added_entry = added_manifest.get(name) if isinstance(added_manifest.get(name), dict) else {}
        tags = _tags_for_directory(directory) | _entry_tags(record, added_entry)
        rule = BUILTIN_STAGE_RULES.get(name)
        if rule is not None:
            stages = list(rule[0])
            rec_stages = set(rule[1])
            def_stages = set(rule[2])
        else:
            # 未显式登记的内置技能：仅在明确属于内容制作/合规审核语义时纳入，避免把上传器/底层工具堆进编辑页
            if record.get("layer") not in {"produce", "publish", "plan"}:
                continue
            inferred = _infer_stages(
                name, str(record.get("description") or ""), str(record.get("layer") or ""),
                tags, is_managed=False,
            )
            if not inferred:
                continue
            # 上传发布类脚本技能不摆进写作抽屉
            if any(token in name for token in ("upload", "publisher", "comment-reply", "calendar")):
                continue
            stages = inferred
            rec_stages = set()
            def_stages = set()
        if requested != "all" and requested not in stages:
            continue
        rows.append(_format_skill_item(
            name=name,
            origin="builtin",
            enabled=bool(record.get("enabled")),
            draft=False,
            layer=str(record.get("layer") or "general"),
            description=str(record.get("description") or ""),
            stages=stages,
            recommended_stages=rec_stages,
            default_stages=def_stages,
            requested_stage=requested,
            tags=tags,
            version=record.get("version") or added_entry.get("version"),
            license_value=record.get("license") or added_entry.get("license"),
            source=record.get("source") or {"type": "builtin", "value": f"skills/builtin/{name}"},
        ))

    try:
        managed_manifest = skill_registry.load_manifest()
    except Exception:  # noqa: BLE001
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
        name = str(record.get("name") or "")
        if not name:
            continue
        directory = managed_root / name
        manifest_entry = installed.get(name) if isinstance(installed.get(name), dict) else {}
        tags = _tags_for_directory(directory) | _entry_tags(record, manifest_entry)
        stages = _infer_stages(
            name, str(record.get("description") or ""), str(record.get("layer") or ""),
            tags, is_managed=True,
        )
        if requested != "all" and requested not in stages:
            continue
        rows.append(_format_skill_item(
            name=name,
            origin=str(record.get("origin") or "imported"),
            enabled=bool(record.get("enabled")),
            draft=bool(record.get("draft")),
            layer=str(record.get("layer") or "general"),
            description=str(record.get("description") or ""),
            stages=stages,
            recommended_stages=set(),
            default_stages=set(),
            requested_stage=requested,
            tags=tags,
            version=record.get("version"),
            license_value=record.get("license"),
            source=record.get("source"),
        ))

    q = (query or "").strip().lower()
    if q:
        rows = [
            item for item in rows
            if q in item["name"].lower()
            or q in item["displayName"].lower()
            or q in item["description"].lower()
            or any(q in tag for tag in item["tags"])
        ]

    # 平台相关性微调：目标平台匹配时优先排前面，但不隐藏其他通用 Skill
    plat = (platform or "").strip().lower()
    plat_hint = PLATFORM_LABELS.get(plat, plat).lower()

    def _platform_boost(item: dict[str, Any]) -> int:
        if not plat:
            return 1
        blob = f"{item['name']} {item['displayName']} {item['description']}".lower()
        if plat in blob or (plat_hint and plat_hint in blob):
            return 0
        if plat == "xiaohongshu" and "xhs" in blob:
            return 0
        if plat == "wechat-oa" and ("gzh" in blob or "wewrite" in blob or "公众号" in blob):
            return 0
        return 1

    rows.sort(key=lambda item: (
        0 if item["isDefault"] else 1,
        0 if item["recommended"] else 1,
        _platform_boost(item),
        0 if item["origin"] == "builtin" else 1,
        item["name"].lower(),
    ))
    return rows


def list_stage_skills_payload(
    stage: str | None = "all",
    *,
    root: Path | str | None = None,
    platform: str = "",
    query: str = "",
    include_disabled: bool = False,
    agent_info: Callable[[], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    requested = _normalize_stage(stage)
    all_items = discover_stage_skills(
        "all", root=root, platform=platform, query="", include_disabled=include_disabled,
    )
    items = (
        discover_stage_skills(
            requested, root=root, platform=platform, query=query, include_disabled=include_disabled,
        )
        if (requested != "all" or (query or "").strip())
        else all_items
    )
    stage_counts = {
        spec["key"]: sum(1 for item in all_items if spec["key"] in item["stages"])
        for spec in STAGES
    }
    agent = _safe_agent_info(agent_info)
    default_id = next((item["name"] for item in items if item.get("isDefault")), "")
    return {
        "stage": requested,
        "stages": [
            {**spec, "count": stage_counts[spec["key"]]}
            for spec in STAGES
        ],
        "items": items,
        "skills": items,
        "total": len(items),
        "defaultId": default_id,
        "agent": agent,
        "root": "skills/builtin + ~/.follvkit/skills",
        "managedRoot": str(skill_registry.managed_root()),
    }


def find_stage_skill(
    skill_name: str,
    *,
    root: Path | str | None = None,
    include_disabled: bool = False,
) -> dict[str, Any] | None:
    wanted = (skill_name or "").strip()
    if not wanted:
        return None
    for item in discover_stage_skills("all", root=root, include_disabled=include_disabled):
        if item["name"] == wanted:
            return item
    # 兜底：如果用户显式点名某个已启用但未分到 5 个环节的内置/受管技能，也允许通过 skill_registry 找到
    base = Path(root if root is not None else skill_registry.PROJECT_ROOT)
    entry = skill_registry.find_skill_entry(wanted, base)
    if entry is None:
        return None
    if not include_disabled and not entry.get("enabled", True):
        return None
    return _format_skill_item(
        name=str(entry.get("name") or wanted),
        origin=str(entry.get("origin") or "builtin"),
        enabled=bool(entry.get("enabled", True)),
        draft=bool(entry.get("draft", False)),
        layer=str(entry.get("layer") or "general"),
        description=str(entry.get("description") or ""),
        stages=["create"],
        recommended_stages=set(),
        default_stages=set(),
        requested_stage="all",
        tags=set(),
        version=entry.get("version"),
        license_value=entry.get("license"),
        source=entry.get("source"),
    )


def load_skill_instructions(
    skill_record: dict[str, Any],
    *,
    root: Path | str | None = None,
    limit: int = 14_000,
) -> str:
    return breakdown_skills_mod.load_skill_instructions(skill_record, root, limit=limit)


def _safe_agent_info(agent_info: Callable[[], dict[str, Any]] | None) -> dict[str, Any]:
    raw: dict[str, Any] = {}
    if agent_info is not None:
        try:
            raw = agent_info() or {}
        except Exception as exc:  # noqa: BLE001
            raw = {"available": False, "note": f"读取运行时状态失败：{exc}"}
    available = bool(raw.get("available"))
    mode = str(raw.get("mode") or ("agent" if available else "none"))
    provider = str(raw.get("provider") or "")
    return {
        "available": available,
        "mode": mode,
        "runtime": str(raw.get("runtime") or "未配置"),
        "provider": provider,
        "model": str(raw.get("model") or "未提供"),
        "note": str(
            raw.get("note")
            or ("会调用已配置的大模型并产生模型用量，需用户明确确认。"
                if available else skill_llm_runner.NO_KEY_GUIDANCE)
        ),
    }


def estimate_skill_tokens(
    *,
    title: str,
    body: str,
    tags: str = "",
    instructions_chars: int = 1800,
    extra_instruction: str = "",
) -> dict[str, Any]:
    context_chars = len(title or "") + len(body or "") + len(tags or "") + len(extra_instruction or "")
    prompt_chars = context_chars + min(instructions_chars, 6000) + 400
    input_tokens = max(250, int(prompt_chars * 0.75))
    output_tokens = max(400, min(2000, int(max(len(body or ""), 400) * 0.85)))
    total_tokens = input_tokens + output_tokens
    return {
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "totalTokens": total_tokens,
        "note": "按当前稿件字数与 Skill 说明粗估，实际以模型运行时账单为准。",
    }


def _read_persona_excerpt(persona: str | None, personas_dir: Path | None) -> str:
    name = (persona or "").strip()
    if not name or personas_dir is None:
        return ""
    safe = Path(name).name
    if safe != name or safe.startswith("."):
        return ""
    for candidate in (personas_dir / f"{safe}.md", personas_dir / safe / "PROFILE.md", personas_dir / safe):
        if candidate.is_file():
            return _read_text(candidate, limit=2400).strip()
    return ""


def _build_execution_prompt(
    *,
    skill_record: dict[str, Any],
    instructions: str,
    stage: str,
    title: str,
    body: str,
    tags: str,
    platform: str,
    persona_name: str,
    persona_text: str,
    extra_instruction: str,
) -> str:
    platform_label = PLATFORM_LABELS.get(platform, platform or "通用平台")
    is_compliance = stage == "compliance" or "compliance" in (skill_record.get("stages") or [])
    parts = [
        f"你正在 FollvKit 中按用户明确授权执行 Skill「{skill_record['displayName']}」（`{skill_record['name']}`）。",
        f"目标平台：{platform_label}。",
    ]
    if persona_name:
        parts.append(f"当前账号画像：{persona_name}。")
    if persona_text:
        parts.append(f"## 画像参考（节选）\n{persona_text[:1800]}")
    if instructions:
        parts.append(f"## Skill 指导说明\n{instructions}")
    if is_compliance:
        parts.append(
            "## 输出要求（发布前合规审核）\n"
            "请以清晰的中文 Markdown 分节输出，不要改写原始稿件文件：\n"
            "1. `## 风险总评`：给出风险等级（Blocker / High / Medium / Low / Pass / 待核验）与一句话结论；未提供的视频/封面/资质一律标 `待核验`，不得直接给 Pass。\n"
            "2. `## 风险点与依据`：逐条列出命中的原句、涉及风险类别与严重级别；若未见明显风险也请说明检查范围。\n"
            "3. `## 修改建议`：针对每个风险点给出可直接替换的改写建议。\n"
            "4. `## 待核验与人工确认项`：列出本次未能覆盖或需要创作者人工核对的事项（如素材版权、资质、最终预览）。\n"
            "注意：审核结果仅供参考，不替代法务意见，是否发布由创作者人工确认。"
        )
    else:
        parts.append(
            "## 输出要求\n"
            "请直接输出清晰、可编辑的中文 Markdown 内容（可用二级标题 `## ` 分节），"
            "避免空泛寒暄，便于创作者一键写回正文或另存为新版本。"
        )
    if extra_instruction:
        parts.append(f"## 创作者补充要求\n{extra_instruction.strip()}")
    parts.append(
        "## 当前稿件上下文\n"
        f"- 标题：{title or '（暂无标题）'}\n"
        f"- 标签：{tags or '（无）'}\n"
        f"- 正文：\n{body or '（暂无正文）'}"
    )
    return "\n\n".join(parts)


def _local_compliance_fallback(
    *,
    skill_record: dict[str, Any],
    title: str,
    body: str,
    tags: str,
    platform: str,
    degraded_reason: str,
) -> dict[str, Any]:
    """无 Agent 运行时对合规审核做明确降级：本地基础敏感词/极限词扫描 + 人工核验清单。"""
    platform_label = PLATFORM_LABELS.get(platform, platform or "通用平台")
    combined = f"{title}\n{body}\n{tags}"
    absolute_hits = [term for term in _LOCAL_ABSOLUTE_TERMS if term in combined]
    diversion_hits = [term for term in _LOCAL_DIVERSION_TERMS if term.lower() in combined.lower()]
    basic_gaps: list[str] = []
    if not (title or "").strip():
        basic_gaps.append("标题为空，发布前请补充清晰、不夸大的标题。")
    if not (body or "").strip():
        basic_gaps.append("正文为空，当前无法对正文语境做完整检查。")

    if absolute_hits or diversion_hits:
        level = "High"
        verdict = f"本地基础规则检出 {len(absolute_hits) + len(diversion_hits)} 类潜在高风险词，建议先修改再发布。"
    else:
        level = "待核验"
        verdict = "本地基础规则未命中常见极限词/引流词，但缺少 AI 语义审核与视觉检查，整体结论为「待核验」。"

    risk_lines: list[str] = []
    if absolute_hits:
        risk_lines.append(
            f"- **【High · 广告法/极限词】** 命中：`{'`、`'.join(absolute_hits)}`。建议改为具体场景描述或可验证事实，去掉绝对化承诺。"
        )
    if diversion_hits:
        risk_lines.append(
            f"- **【High · 站外引流风险】** 命中：`{'`、`'.join(diversion_hits)}`。{platform_label} 对私信/微信/二维码引流管控严格，建议移除站外联系方式。"
        )
    for gap in basic_gaps:
        risk_lines.append(f"- **【Medium · 信息缺失】** {gap}")
    if not risk_lines:
        risk_lines.append("- 未命中本地基础极限词与常见引流词表（覆盖面有限，不能等同于平台审核通过）。")

    suggestion_lines = [
        "- 将绝对化用语（如“第一/唯一/100%/根治”）替换为个人真实体验或带前提条件的客观表述。",
        "- 移除微信/二维码/私信导流措辞，避免触碰平台外链与站外引流红线。",
        "- 若涉及医疗、健康、金融、带货或第三方素材，请人工核验资质与授权证明后再确认发布。",
    ]

    markdown = "\n\n".join([
        f"# 合规审核预检（本地降级）",
        f"## 风险总评\n- **风险等级**：`{level}`\n- **目标平台**：{platform_label}\n- **结论**：{verdict}",
        "## 风险点与修改建议\n" + "\n".join(risk_lines),
        "## 通用改写与人工核验建议\n" + "\n".join(suggestion_lines),
    ])
    normalized = result_mod.normalize_skill_output(
        markdown,
        work={"title": f"合规审核（{platform_label}）"},
        skill={
            "name": skill_record["name"],
            "displayName": skill_record["displayName"],
            "origin": skill_record["origin"],
            "isDefault": skill_record["isDefault"],
        },
    )
    normalized["fallbackNotice"] = degraded_reason
    normalized["summary"] = f"[{level}] {verdict}"
    return normalized


def _unavailable_fallback(
    *,
    skill_record: dict[str, Any],
    degraded_reason: str,
) -> dict[str, Any]:
    markdown = (
        f"## 降级说明\n{degraded_reason}\n\n"
        "## 下一步建议\n"
        "- 请先在「设置 → 模型配置」中填写主流大模型 API Key（支持 OpenAI / DeepSeek / OpenRouter / 硅基流动 / Anthropic 等），无需安装 OpenClaw 即可直接运行 Skill。\n"
        "- 若希望使用本机文件或命令工具，也可在「设置 → Agent 底座」启用已安装的底座或启动 OpenClaw Gateway。"
    )
    normalized = result_mod.normalize_skill_output(
        markdown,
        work={"title": skill_record["displayName"]},
        skill={
            "name": skill_record["name"],
            "displayName": skill_record["displayName"],
            "origin": skill_record["origin"],
            "isDefault": skill_record["isDefault"],
        },
    )
    normalized["fallbackNotice"] = degraded_reason
    normalized["summary"] = degraded_reason
    return normalized


def _summarize_result(normalized: dict[str, Any], fallback: str = "") -> str:
    summary = str(normalized.get("summary") or "").strip()
    if summary:
        return summary[:220]
    md = str(normalized.get("markdown") or "").strip()
    if md:
        plain = re.sub(r"[#*`>\-\[\]()]+", " ", md)
        plain = re.sub(r"\s+", " ", plain).strip()
        if plain:
            return plain[:220]
    return fallback[:220]


def execute_content_skill(
    *,
    skill_name: str,
    content_id: str = "",
    spec_id: str = "",
    stage: str = "",
    title: str = "",
    body: str = "",
    tags: str = "",
    platform: str = "",
    persona: str | None = None,
    extra_instruction: str = "",
    confirm_ai: bool = True,
    root: Path | str | None = None,
    personas_dir: Path | None = None,
    content_store: Any = None,
    agent_runner: Callable[..., str] | None = None,
    agent_info: Callable[[], dict[str, Any]] | None = None,
    llm_env: Mapping[str, str] | None = None,
    timeout: float | None = None,
) -> dict[str, Any]:
    """在指定稿件上下文上执行单个已启用 Skill，并把结果写入该内容的 skillRuns。"""
    if not confirm_ai:
        raise ContentSkillError(
            "执行 Skill 会触发 AI 模型调用，需要用户明确确认（confirm_ai=true）。",
            status_code=400,
            code="confirmation_required",
        )
    skill_record = find_stage_skill(skill_name, root=root)
    if skill_record is None:
        raise ContentSkillError(
            f"Skill「{skill_name}」不存在或已停用，请先在「技能库」确认状态。",
            status_code=404,
            code="skill_not_found",
        )

    if agent_runner is None and agent_info is None and llm_env is not None:
        agent_info, agent_runner = skill_llm_runner.make_direct_runner(
            env=llm_env,
            timeout=timeout or skill_llm_runner.DEFAULT_SKILL_LLM_TIMEOUT,
        )

    effective_stage = (
        stage.strip().lower()
        if stage and stage.strip().lower() in STAGE_META
        else skill_record["primaryStage"]
    )
    is_compliance = effective_stage == "compliance" or "compliance" in (skill_record.get("stages") or [])
    instructions = load_skill_instructions(skill_record, root=root)
    token_estimate = estimate_skill_tokens(
        title=title,
        body=body,
        tags=tags,
        instructions_chars=len(instructions),
        extra_instruction=extra_instruction,
    )
    agent = _safe_agent_info(agent_info)
    run_id = f"skillrun-{uuid.uuid4().hex[:12]}"
    now_ts = time.time()
    iso_at = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    platform_label = PLATFORM_LABELS.get(platform, platform) or (spec_id or "母版")

    status = "succeeded"
    degraded = False
    degraded_reason = ""
    error_message = ""
    normalized: dict[str, Any]

    if not agent["available"] or agent_runner is None:
        status = "degraded"
        degraded = True
        degraded_reason = (
            f"未检测到可用的大模型 API Key 或 Agent 运行时（{agent['runtime']}：{agent['note']}），"
            + (
                f"已降级为本地基础规则预检（未调用模型）；请先在设置中配置大模型 API Key 后再使用「{skill_record['displayName']}」做完整 AI 审核。"
                if is_compliance
                else f"无法由 AI 执行 Skill「{skill_record['displayName']}」。请先在设置中配置大模型 API Key（无需安装 OpenClaw）后重试。"
            )
        )
        if is_compliance:
            normalized = _local_compliance_fallback(
                skill_record=skill_record,
                title=title,
                body=body,
                tags=tags,
                platform=platform,
                degraded_reason=degraded_reason,
            )
        else:
            normalized = _unavailable_fallback(
                skill_record=skill_record,
                degraded_reason=degraded_reason,
            )
    else:
        persona_text = _read_persona_excerpt(persona, personas_dir)
        prompt = _build_execution_prompt(
            skill_record=skill_record,
            instructions=instructions,
            stage=effective_stage,
            title=title,
            body=body,
            tags=tags,
            platform=platform,
            persona_name=str(persona or "").strip(),
            persona_text=persona_text,
            extra_instruction=extra_instruction,
        )
        usage_context = {
            "operation": "content_skill",
            "object_ref": f"content:{content_id}" if content_id else f"skill:{skill_record['name']}",
            "object_title": title or skill_record["displayName"],
            "source_kind": "skill",
            "source_id": skill_record["name"],
            "persona_id": persona,
            "trigger": "user",
            "label": f"{skill_record['displayName']}（{effective_stage}）",
        }
        try:
            raw_output = agent_runner(prompt, usage_context=usage_context)
        except Exception as exc:  # noqa: BLE001
            status = "failed"
            error_message = f"Skill「{skill_record['displayName']}」执行失败：{exc}"
            normalized = result_mod.normalize_skill_output(
                f"## 执行失败\n{error_message}",
                work={"title": skill_record["displayName"]},
                skill={
                    "name": skill_record["name"],
                    "displayName": skill_record["displayName"],
                    "origin": skill_record["origin"],
                    "isDefault": skill_record["isDefault"],
                },
            )
            normalized["fallbackNotice"] = error_message
        else:
            if not isinstance(raw_output, str) or skill_llm_runner.is_error_sentinel(raw_output):
                status = "failed"
                detail = str(raw_output or "").strip()[:240]
                error_message = (
                    f"Skill「{skill_record['displayName']}」执行失败：{detail}"
                    if detail
                    else (
                        f"Skill「{skill_record['displayName']}」未返回任何内容。"
                        "请检查大模型 API Key / 网络连接或当前底座配置后重试。"
                    )
                )
                normalized = result_mod.normalize_skill_output(
                    f"## 执行未返回结果\n{error_message}",
                    work={"title": skill_record["displayName"]},
                    skill={
                        "name": skill_record["name"],
                        "displayName": skill_record["displayName"],
                        "origin": skill_record["origin"],
                        "isDefault": skill_record["isDefault"],
                    },
                )
                normalized["fallbackNotice"] = error_message
            else:
                normalized = result_mod.normalize_skill_output(
                    raw_output,
                    work={"title": title or skill_record["displayName"]},
                    skill={
                        "name": skill_record["name"],
                        "displayName": skill_record["displayName"],
                        "origin": skill_record["origin"],
                        "isDefault": skill_record["isDefault"],
                    },
                )
                normalized["engine"] = {
                    "id": agent.get("mode") or agent["runtime"],
                    "runtime": agent["runtime"],
                    "provider": agent.get("provider") or "",
                    "model": agent["model"],
                    "callsModel": True,
                }

    full_output = str(normalized.get("markdown") or "")[:60_000]
    summary = _summarize_result(normalized, fallback=error_message or degraded_reason or skill_record["displayName"])

    run_record: dict[str, Any] = {
        "id": run_id,
        "skill": skill_record["name"],
        "displayName": skill_record["displayName"],
        "origin": skill_record["origin"],
        "stage": effective_stage,
        "label": skill_record["displayName"],
        "target": platform_label,
        "specId": spec_id or "",
        "status": status,
        "degraded": degraded,
        "degradedReason": degraded_reason,
        "runtime": agent["runtime"] if status == "succeeded" else "local",
        "model": agent["model"] if status == "succeeded" else "none",
        "summary": summary,
        "output": full_output,
        "result": normalized,
        "tokenEstimate": token_estimate,
        "at": iso_at,
        "timestamp": now_ts,
        "before": {"title": title, "body": body, "tags": tags},
    }

    updated_doc = None
    record_warning = ""
    if content_id and content_store is not None:
        try:
            updated_doc = content_store.record_skill_run(content_id, run_record)
        except Exception as exc:  # noqa: BLE001
            record_warning = f"执行记录未能写入内容元数据：{exc}"

    return {
        "ok": status == "succeeded",
        "status": status,
        "degraded": degraded,
        "degradedReason": degraded_reason,
        "error": error_message,
        "warning": record_warning,
        "skill": skill_record,
        "stage": effective_stage,
        "result": normalized,
        "run": run_record,
        "doc": updated_doc,
        "tokenEstimate": token_estimate,
        "agent": agent,
    }
