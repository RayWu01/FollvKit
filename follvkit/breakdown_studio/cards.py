"""四块结论卡：一句话结论、爆款要素、可复刻动作、可复用 idea。

设计原则：
- 核心四块只取**有证据支撑**的发现（事实 / 判断 / 方法），每条都带可回查引用；
- 原 ``hypothesis``（待验证假设）不再进核心四块，集中降级到「局限说明」；
- 证据不足时明确写「材料不足，无法判断（缺：…）」，并提示补充材料；
- 选题衍生（可复用 idea）即使本次运行没有单独跑 topics 维度，也会基于同一份
  材料快照用本地规则补齐 2–5 条，并保留来源证据。

这里不调用任何模型；由运行快照与发现确定性生成，便于 pytest 直接断言。
"""
from __future__ import annotations

import hashlib
from typing import Any, Iterable

from . import analysis
from .constants import DIMENSION_MAP

MISSING_PREFIX = "材料不足，无法判断"

BLOCK_LABELS = {
    "summary": "一句话结论",
    "elements": "爆款要素拆解",
    "actions": "可复刻动作",
    "ideas": "可复用 idea",
}


def _hash(value: str, size: int = 10) -> str:
    return hashlib.sha1(value.encode("utf-8")).hexdigest()[:size]


def _clip(text: Any, limit: int = 120) -> str:
    value = " ".join(str(text or "").split())
    if len(value) <= limit:
        return value
    return value[: max(1, limit - 1)].rstrip() + "…"


def _dim_label(dim_id: str) -> str:
    return (DIMENSION_MAP.get(dim_id) or {}).get("label", dim_id)


def _missing_text(labels: Iterable[str]) -> str:
    unique: list[str] = []
    for label in labels:
        if label and label not in unique:
            unique.append(label)
    detail = "、".join(unique) if unique else "所需材料"
    return f"{MISSING_PREFIX}（缺：{detail}）；请补充缺失材料后再分析"


def _ready(material: dict) -> bool:
    return (
        not material.get("excluded")
        and material.get("status") in {"available", "partial"}
    )


def _material_citation(material: dict) -> dict | None:
    """从材料本身构造一条可点击回原文的证据引用。"""
    text = material.get("text") or ""
    if not text.strip():
        return None
    first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    quote = (first_line or text.strip())[:120]
    start = text.find(quote)
    if start < 0:
        quote = text.strip()[:120]
        start = text.find(quote)
    if start < 0:
        return None
    ev = {
        "id": "ev_card_" + _hash(f"{material.get('id')}|{quote}", 12),
        "materialId": material.get("id") or "",
        "kind": material.get("kind") or "",
        "slot": material.get("slot") or "",
        "source": material.get("source") or "",
        "quote": quote,
        "start": start,
        "end": start + len(quote),
        "locator": {},
    }
    return ev


def _cite(ev: dict, finding: dict | None = None, *, derived: bool = False) -> dict:
    out = {**ev}
    if finding:
        out["findingId"] = finding.get("id") or ""
        out["dimensionId"] = finding.get("dimensionId") or finding.get("dimension_id") or ""
        out["dimensionLabel"] = _dim_label(out["dimensionId"])
    out["derived"] = bool(derived)
    return out


def _finding_evidence(finding: dict) -> list[dict]:
    evs = []
    for ev in finding.get("evidence") or []:
        if isinstance(ev, dict) and ev.get("quote"):
            evs.append(ev)
    return evs


def _supported(finding: dict) -> bool:
    return (
        isinstance(finding, dict)
        and finding.get("kind") in {"fact", "interpretation", "method"}
        and bool(str(finding.get("text") or "").strip())
        and bool(_finding_evidence(finding))
    )


def _core_missing(materials: list[dict], items: list[dict]) -> list[str]:
    ready = [m for m in materials if _ready(m)]
    kinds = {m.get("kind") for m in ready}
    labels: list[str] = []

    def add(label: str) -> None:
        if label and label not in labels:
            labels.append(label)

    if "title" not in kinds:
        add("标题")
    if not ({"body", "transcript"} & kinds):
        add("正文")
    if "comments" not in kinds:
        add("评论")
    if not ({"cover", "image", "video"} & kinds):
        add("封面")
    if "metrics" not in kinds:
        add("数据")
    if "persona" not in kinds:
        add("画像")
    for item in items:
        if item.get("status") == "blocked":
            for missing in item.get("missing") or []:
                add(_clip(missing, 16))
    return labels


def _ctx(work: dict, materials: list[dict], findings: list[dict], persona: str,
         question: str, settings: dict) -> analysis.AnalysisContext:
    return analysis.AnalysisContext(
        work=work, materials=materials, persona=persona or "",
        question=question or "", settings=settings or {},
        prior_findings=findings,
    )


def _supplement(dim_id: str, ctx: analysis.AnalysisContext,
                cache: dict[str, list[dict]]) -> list[dict]:
    if dim_id in cache:
        return cache[dim_id]
    try:
        result = analysis.analyze(dim_id, ctx)
    except Exception:  # noqa: BLE001 —— 卡片补全失败不影响主结果
        cache[dim_id] = []
        return []
    rows = []
    if isinstance(result, dict) and result.get("status") == "done":
        for finding in result.get("findings") or []:
            if _supported(finding):
                rows.append(finding)
    cache[dim_id] = rows
    return rows


def _unique_evidence(rows: Iterable[dict], limit: int = 6) -> list[dict]:
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for ev in rows:
        key = (str(ev.get("materialId") or ""), str(ev.get("quote") or ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(ev)
        if len(out) >= limit:
            break
    return out


def _evidence_rows(finding: dict, *, derived: bool = False) -> list[dict]:
    return [_cite(ev, finding, derived=derived) for ev in _finding_evidence(finding)]


def _block_state(insufficient: bool, missing: list[str]) -> dict:
    return {
        "insufficient": bool(insufficient),
        "missing": list(missing),
        "message": _missing_text(missing) if insufficient else "",
    }


def _sort_findings(findings: list[dict], dimension_order: list[str]) -> list[dict]:
    kind_rank = {"interpretation": 0, "fact": 1, "method": 2}
    dim_rank = {dim: index for index, dim in enumerate(dimension_order)}
    return sorted(
        findings,
        key=lambda f: (
            kind_rank.get(f.get("kind"), 9),
            dim_rank.get(f.get("dimensionId") or f.get("dimension_id") or "", 99),
            -len(f.get("text") or ""),
        ),
    )


def _format_text(materials: list[dict]) -> tuple[str, dict | None, bool]:
    ready = [m for m in materials if _ready(m)]
    by_kind = {m.get("kind"): m for m in ready}
    video = by_kind.get("video")
    images = [m for m in ready if m.get("kind") == "image"]
    cover = by_kind.get("cover")
    body = by_kind.get("body")
    transcript = by_kind.get("transcript")
    title = by_kind.get("title")
    if video:
        duration = (video.get("meta") or {}).get("duration")
        suffix = f"（{float(duration):.1f}s）" if duration else ""
        return f"视频{suffix}", _material_citation(video), True
    if cover or images:
        count = (1 if cover else 0) + len(images)
        label = f"图文（封面/图组 {count} 张）"
        return label, _material_citation(cover or images[0]), True
    if body or transcript:
        return "纯文字/转写", _material_citation(body or transcript), True
    if title:
        return "标题-only（未获取到正文/封面）", _material_citation(title), True
    return "形式未知", None, False


def _why_fields(findings: list[dict], materials: list[dict],
                ctx: analysis.AnalysisContext, cache: dict[str, list[dict]],
                missing: list[str]) -> dict:
    supported = [f for f in findings if _supported(f)]
    all_supported = list(supported)

    def pick(dims: tuple[str, ...], kinds: tuple[str, ...] | None = None,
             supplement: bool = True) -> dict | None:
        nonlocal all_supported
        for dim in dims:
            rows = [f for f in supported if (f.get("dimensionId") or f.get("dimension_id")) == dim]
            if not rows and supplement:
                rows = _supplement(dim, ctx, cache)
            if kinds:
                rows = [f for f in rows if f.get("kind") in kinds]
            if rows:
                return _sort_findings(rows, list(dims))[0]
        return None

    why: dict[str, dict] = {}

    # 选题：优先主题词 + 标题；没有标题时从正文/评论里取主题线索
    title_mat = next((m for m in materials if _ready(m) and m.get("kind") == "title"), None)
    body_mat = next((m for m in materials if _ready(m) and m.get("kind") in {"body", "transcript"}), None)
    comments_mat = next((m for m in materials if _ready(m) and m.get("kind") == "comments"), None)
    topic_source = title_mat or body_mat or comments_mat
    if topic_source:
        theme = analysis._theme(
            (title_mat or {}).get("text") or ""
        ) or analysis._theme(
            (body_mat or {}).get("text") or ""
        ) or analysis._theme((comments_mat or {}).get("text") or "")
        title_text = ((title_mat or {}).get("text") or "").strip()
        excerpt = _clip(title_text or (topic_source.get("text") or ""), 70)
        text = f"{theme}：{excerpt}" if theme else f"围绕「{excerpt}」展开"
        ev = _material_citation(topic_source)
        why["topic"] = {
            "label": "选题",
            "supported": True,
            "text": text,
            "missing": [],
            "evidence": [ev] if ev else [],
        }
    else:
        why["topic"] = {
            "label": "选题", "supported": False, "text": _missing_text(missing),
            "missing": list(missing), "evidence": [],
        }

    # 人群情绪：情绪设计 / 需求 / 评论区
    emotion_finding = pick(("emotion", "needs", "comments"), ("interpretation", "fact"))
    if emotion_finding:
        why["emotion"] = {
            "label": "人群情绪",
            "supported": True,
            "text": _clip(emotion_finding.get("text"), 140),
            "missing": [],
            "evidence": _evidence_rows(emotion_finding, derived=emotion_finding not in supported),
        }
    else:
        why["emotion"] = {
            "label": "人群情绪", "supported": False,
            "text": _missing_text(missing), "missing": list(missing), "evidence": [],
        }

    # 触发点：钩子 / 标题 / 结构
    trigger_finding = pick(("hook", "title", "structure", "cover", "visual"),
                           ("interpretation", "fact"))
    if trigger_finding:
        why["trigger"] = {
            "label": "触发点",
            "supported": True,
            "text": _clip(trigger_finding.get("text"), 140),
            "missing": [],
            "evidence": _evidence_rows(trigger_finding, derived=trigger_finding not in supported),
        }
    else:
        why["trigger"] = {
            "label": "触发点", "supported": False,
            "text": _missing_text(missing), "missing": list(missing), "evidence": [],
        }

    # 形式：从材料类型直接判断
    format_text, format_ev, format_ok = _format_text(materials)
    why["format"] = {
        "label": "形式",
        "supported": format_ok,
        "text": format_text if format_ok else _missing_text(missing),
        "missing": [] if format_ok else list(missing),
        "evidence": [_cite(format_ev, derived=True)] if format_ev else [],
    }
    return why


def _summary(findings: list[dict], materials: list[dict], ctx: analysis.AnalysisContext,
             cache: dict[str, list[dict]], missing: list[str]) -> dict:
    why = _why_fields(findings, materials, ctx, cache, missing)
    parts: list[str] = []
    for key, prefix in (("topic", "选题"), ("trigger", "触发点"),
                        ("emotion", "人群情绪"), ("format", "形式")):
        field = why[key]
        if field.get("supported"):
            parts.append(f"{prefix}：{field['text']}")
    supported_any = bool(parts)
    text = "；".join(parts) + ("。" if parts else "")
    if not supported_any:
        text = _missing_text(missing)
    evidence: list[dict] = []
    for field in why.values():
        evidence.extend(field.get("evidence") or [])
    summary_missing = [] if supported_any else list(missing)
    return {
        "text": text,
        "supported": supported_any,
        "insufficient": not supported_any,
        "missing": summary_missing,
        "message": _missing_text(summary_missing) if summary_missing else "",
        "why": why,
        "evidence": _unique_evidence(evidence, limit=8),
    }


def _elements(findings: list[dict], ctx: analysis.AnalysisContext,
              cache: dict[str, list[dict]], missing: list[str]) -> list[dict]:
    candidates = [
        f for f in findings
        if _supported(f)
        and (f.get("dimensionId") or f.get("dimension_id")) not in {"topics", "template"}
    ]
    order = ["title", "hook", "structure", "emotion", "needs", "comments",
             "performance", "visual", "style", "interaction", "cover", "dialogue",
             "spread", "persona_fit"]
    picked: list[dict] = []
    seen_texts: set[str] = set()

    def add_rows(rows: list[dict]) -> None:
        for finding in _sort_findings(rows, order):
            if len(picked) >= 4:
                return
            text = str(finding.get("text") or "").strip()
            key = f"{(finding.get('dimensionId') or finding.get('dimension_id'))}|{text}"
            if not text or key in seen_texts:
                continue
            seen_texts.add(key)
            picked.append(finding)

    add_rows(candidates)
    if len(picked) < 2:
        for dim in ("title", "hook", "structure", "emotion", "needs", "comments", "cover", "visual"):
            if len(picked) >= 4:
                break
            add_rows(_supplement(dim, ctx, cache))

    rows = []
    for finding in picked[:4]:
        dim_id = finding.get("dimensionId") or finding.get("dimension_id") or ""
        kind = finding.get("kind") or "fact"
        explanation = str(finding.get("explanation") or "").strip()
        if not explanation:
            if kind == "fact":
                explanation = "材料里可直接核对的事实，是判断这条写法为何有效的基础依据。"
            elif kind == "method":
                explanation = "从当前材料抽象出的可复用做法，换题材仍可套用。"
            else:
                explanation = "基于材料原文的分析判断，不是平台因果结论。"
        rows.append({
            "id": "el_" + _hash(f"{dim_id}|{finding.get('text')}"),
            "findingId": finding.get("id") or "",
            "dimensionId": dim_id,
            "dimensionLabel": _dim_label(dim_id),
            "kind": kind,
            "action": _clip(finding.get("text"), 180),
            "text": str(finding.get("text") or ""),
            "why": _clip(explanation, 180),
            "explanation": explanation,
            "limitations": str(finding.get("limitations") or ""),
            "evidence": _evidence_rows(finding),
            "derived": not bool(finding.get("id")),
        })
    return rows


def _action_materials(finding: dict) -> str:
    template = finding.get("template") or {}
    scope = str(template.get("scope") or "").strip()
    mapping = {
        "title-only": "只需标题",
        "title": "标题（有正文可选）",
        "body": "正文/转写",
        "graphic": "封面/图组",
        "video": "视频/字幕",
    }
    if scope in mapping:
        return mapping[scope]
    dim = finding.get("dimensionId") or finding.get("dimension_id") or ""
    return {
        "title": "只需标题",
        "hook": "正文/转写",
        "structure": "正文/转写",
        "style": "正文/转写",
        "visual": "图组/视频",
        "cover": "封面/图组",
        "emotion": "正文/图片/视频",
        "needs": "正文/评论",
        "interaction": "正文/评论",
        "comments": "评论样本",
        "template": "标题/正文",
        "topics": "至少一条可追溯材料",
    }.get(dim, "原文材料")


def _action_difficulty(finding: dict) -> str:
    template = finding.get("template") or {}
    scope = str(template.get("scope") or "")
    dim = finding.get("dimensionId") or finding.get("dimension_id") or ""
    if scope == "title-only" or dim in {"title", "hook", "topics"}:
        return "低"
    if dim in {"visual", "video", "persona_fit"}:
        return "中"
    return "中"


def _actions(findings: list[dict], ctx: analysis.AnalysisContext,
             cache: dict[str, list[dict]], missing: list[str]) -> list[dict]:
    method_rows = [
        f for f in findings
        if _supported(f) and f.get("kind") == "method"
        and (f.get("dimensionId") or f.get("dimension_id")) != "topics"
    ]
    order = ["template", "title", "structure", "hook", "visual", "style",
             "cover", "needs", "interaction", "emotion", "persona_fit"]
    if len(method_rows) < 2:
        method_rows.extend(_supplement("template", ctx, cache))
    seen: set[str] = set()
    actions: list[dict] = []

    def push(finding: dict, *, derived: bool) -> None:
        if len(actions) >= 4:
            return
        dim_id = finding.get("dimensionId") or finding.get("dimension_id") or ""
        template = finding.get("template") if isinstance(finding.get("template"), dict) else None
        raw_text = str(finding.get("text") or "").strip()
        title = ""
        if template and template.get("name"):
            title = str(template["name"])
        elif finding.get("kind") == "method":
            title = _clip(raw_text.split("：", 1)[0] if "：" in raw_text else raw_text, 36)
        else:
            title = _clip(raw_text, 36)
        if not title:
            title = f"复刻{_dim_label(dim_id)}做法"
        key = title
        if key in seen:
            return
        seen.add(key)
        steps = []
        if template:
            steps = [str(step) for step in template.get("steps") or [] if str(step).strip()]
        detail_parts = []
        method = str(finding.get("method") or "").strip()
        if method:
            detail_parts.append(method)
        elif steps:
            detail_parts.append(" → ".join(steps))
        else:
            detail_parts.append(raw_text if finding.get("kind") == "method" else _clip(raw_text, 140))
        if finding.get("explanation") and finding.get("explanation") not in detail_parts:
            detail_parts.append(str(finding["explanation"]))
        actions.append({
            "id": "act_" + _hash(f"{dim_id}|{title}|{raw_text}"),
            "findingId": finding.get("id") or "",
            "dimensionId": dim_id,
            "dimensionLabel": _dim_label(dim_id),
            "title": title,
            "detail": _clip("；".join(detail_parts), 260),
            "template": template or None,
            "materials": _action_materials(finding),
            "difficulty": _action_difficulty(finding),
            "evidence": _evidence_rows(finding),
            "derived": derived or not bool(finding.get("id")),
        })

    for finding in _sort_findings(method_rows, order):
        push(finding, derived=not bool(finding.get("id")))
    if len(actions) < 2:
        # 方法发现不足时，用有证据的判断/事实转成可照做的动作，明确标记为派生
        fallback = _sort_findings(
            [f for f in findings if _supported(f)
             and (f.get("dimensionId") or f.get("dimension_id")) not in {"topics"}],
            order,
        )
        for finding in fallback:
            if len(actions) >= 4:
                break
            dim_id = finding.get("dimensionId") or finding.get("dimension_id") or ""
            text = str(finding.get("text") or "").strip()
            if finding.get("kind") == "method":
                push(finding, derived=False)
                continue
            # 把判断改写成可复刻动作，不新增事实
            clone = dict(finding)
            clone["text"] = f"复刻「{_dim_label(dim_id)}」写法：{_clip(text, 100)}"
            clone["method"] = (
                f"照材料里的结构替换成自己的题材与真实素材后使用；原文依据：{_clip(text, 80)}"
            )
            clone.pop("template", None)
            push(clone, derived=True)
    return actions[:4]


def _ideas(findings: list[dict], materials: list[dict],
           ctx: analysis.AnalysisContext, settings: dict,
           missing: list[str]) -> list[dict]:
    topic_rows = [f for f in findings if isinstance(f.get("topic"), dict)]
    derived_rows: list[dict] = []
    if len(topic_rows) < 2:
        try:
            count = int((settings or {}).get("topic_count") or 3)
        except (TypeError, ValueError):
            count = 3
        count = max(2, min(5, count))
        topic_ctx = analysis.AnalysisContext(
            work=ctx.work, materials=ctx.materials, persona=ctx.persona,
            question=ctx.question, settings={**ctx.settings, "topic_count": count},
            prior_findings=ctx.prior_findings,
        )
        result = analysis.analyze_topics(topic_ctx)
        if isinstance(result, dict) and result.get("status") == "done":
            derived_rows = [
                f for f in result.get("findings") or []
                if isinstance(f, dict) and isinstance(f.get("topic"), dict)
                and _finding_evidence(f)
            ]

    rows: list[dict] = []
    seen: set[str] = set()
    for finding in [*topic_rows, *derived_rows]:
        if len(rows) >= 5:
            break
        topic = finding.get("topic") or {}
        title = str(topic.get("title") or finding.get("text") or "").strip()
        if not title or title in seen:
            continue
        seen.add(title)
        rows.append({
            "id": "idea_" + _hash(f"{title}|{topic.get('angle') or ''}"),
            "findingId": finding.get("id") or "",
            "label": str(topic.get("label") or ""),
            "title": title,
            "angle": str(topic.get("angle") or finding.get("explanation") or ""),
            "audience": str(topic.get("audience") or ""),
            "risk": str(topic.get("risk") or ""),
            "sourceQuote": str(topic.get("sourceQuote") or ""),
            "theme": str(topic.get("theme") or ""),
            "evidence": _evidence_rows(finding, derived=not bool(finding.get("id"))),
            "derived": not bool(finding.get("id")),
        })
        if len(rows) >= 5:
            break
    return rows


def _limitations(findings: list[dict], items: list[dict]) -> list[dict]:
    rows: list[dict] = []
    seen: set[str] = set()
    for finding in findings:
        if not isinstance(finding, dict) or finding.get("kind") != "hypothesis":
            continue
        text = str(finding.get("text") or "").strip()
        if not text or text in seen:
            continue
        seen.add(text)
        dim_id = finding.get("dimensionId") or finding.get("dimension_id") or ""
        rows.append({
            "id": "lim_" + _hash(f"{dim_id}|{text}"),
            "kind": "hypothesis",
            "findingId": finding.get("id") or "",
            "dimensionId": dim_id,
            "dimensionLabel": _dim_label(dim_id),
            "text": text,
            "note": str(finding.get("limitations") or ""),
            "evidence": _evidence_rows(finding),
        })
    # 每个维度的整体局限也收敛进来，避免在核心卡片里重复出现
    for item in items:
        result = item.get("result") if isinstance(item.get("result"), dict) else {}
        note = str(result.get("limitations") or "").strip()
        if not note:
            continue
        dim_id = item.get("dimension_id") or item.get("dimensionId") or ""
        key = f"{dim_id}|{note}"
        if key in seen:
            continue
        seen.add(key)
        rows.append({
            "id": "lim_" + _hash(key),
            "kind": "scope",
            "findingId": "",
            "dimensionId": dim_id,
            "dimensionLabel": _dim_label(dim_id),
            "text": note,
            "note": "",
            "evidence": [],
        })
    return rows


def build_cards(
    *,
    work: dict | None,
    items: list[dict] | None,
    findings: list[dict] | None,
    materials: list[dict] | None,
    settings: dict | None = None,
    persona: str = "",
    question: str = "",
) -> dict:
    work = work or {}
    items = list(items or [])
    findings = [f for f in (findings or []) if isinstance(f, dict)]
    materials = [m for m in (materials or []) if isinstance(m, dict)]
    settings = settings or {}
    missing = _core_missing(materials, items)
    ctx = _ctx(work, materials, findings, persona, question, settings)
    cache: dict[str, list[dict]] = {}

    summary = _summary(findings, materials, ctx, cache, missing)
    elements = _elements(findings, ctx, cache, missing)
    actions = _actions(findings, ctx, cache, missing)
    ideas = _ideas(findings, materials, ctx, settings, missing)
    limitations = _limitations(findings, items)

    elements_missing = list(missing) if len(elements) < 2 else []
    actions_missing = list(missing) if len(actions) < 2 else []
    ideas_missing = list(missing) if len(ideas) < 2 else []

    return {
        "version": 1,
        "available": bool(summary["supported"] or elements or actions or ideas),
        "missing": missing,
        "missingText": _missing_text(missing),
        "summary": summary,
        "elements": elements[:4],
        "actions": actions[:4],
        "ideas": ideas[:5],
        "limitations": limitations,
        "limitationsNote": "原「待验证假设」已降级为局限说明，不再进入核心四块。",
        "blockState": {
            "summary": _block_state(summary["insufficient"], summary["missing"]),
            "elements": _block_state(len(elements) < 2, elements_missing),
            "actions": _block_state(len(actions) < 2, actions_missing),
            "ideas": _block_state(len(ideas) < 2, ideas_missing),
        },
    }
