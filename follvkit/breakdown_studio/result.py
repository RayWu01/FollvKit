"""通用拆解结果契约（RI-022）。

阶段 B 不再把结果强绑定为固定「四块卡片」：无论是内置默认 Skill 的确定性
输出、Agent 返回的 Markdown，还是外部 Skill 返回的不同 JSON 结构，都先归一
成同一份通用结果：

- ``sections``：通用分节（``id`` / ``title`` / ``markdown`` / 可选 ``items``）
- ``markdown``：完整 Markdown（可直接导出或整页渲染）
- ``extras.ideas``：可选衍生选题，支持一键送入选题库
- ``extras.sources``：可选证据来源，可回查材料原文

旧版运行记录仍由 ``build_default_result`` 从既有 cards / findings 生成同一份
通用契约，保证历史数据可读。
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable

RESULT_VERSION = 2
DEFAULT_SKILL_NAME = "skill-viral-breakdown"

_TITLE_KEYS = ("title", "name", "heading", "label", "section", "topic", "summary_title")
_MARKDOWN_KEYS = ("markdown", "md", "content", "text", "body", "description", "detail")

KEY_LABELS: dict[str, str] = {
    "hook": "钩子",
    "hooks": "钩子",
    "opening": "开头",
    "structure": "结构",
    "content_structure": "内容结构",
    "why_viral": "为什么会火",
    "whyViral": "为什么会火",
    "why": "为什么有效",
    "actions": "可复刻动作",
    "action": "可复刻动作",
    "template": "可复用模板",
    "templates": "可复用模板",
    "ideas": "可复用选题",
    "idea": "可复用选题",
    "summary": "一句话结论",
    "title_analysis": "标题分析",
    "cover": "封面",
    "visual": "视觉与镜头",
    "emotion": "情绪设计",
    "comments": "评论区",
    "sources": "证据来源",
    "evidence": "证据",
    "risk": "风险",
    "angle": "角度",
    "audience": "目标受众",
    "steps": "步骤",
    "points": "要点",
    "notes": "备注",
    "limitations": "局限说明",
    "missing": "缺失材料",
    "strengths": "亮点",
    "weaknesses": "不足",
    "suggestions": "建议",
    "keywords": "关键词",
    "tags": "标签",
    "metrics": "数据表现",
    "performance": "数据表现",
    "score": "评分",
    "scores": "评分",
    "conclusion": "结论",
    "advice": "建议",
    "takeaways": "可复用要点",
}


def _sha(value: str, size: int = 10) -> str:
    return hashlib.sha1((value or "").encode("utf-8")).hexdigest()[:size]


def _slug(value: str, fallback: str = "section") -> str:
    raw = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff_-]+", "-", str(value or "")).strip("-")
    return raw[:40] or f"{fallback}-{_sha(value or fallback, 6)}"


def human_label(key: str) -> str:
    text = str(key or "").strip()
    if not text:
        return "内容"
    if text in KEY_LABELS:
        return KEY_LABELS[text]
    lowered = text.lower()
    if lowered in KEY_LABELS:
        return KEY_LABELS[lowered]
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text)
    spaced = spaced.replace("_", " ").replace("-", " ").strip()
    token = spaced.lower().replace(" ", "_")
    if token in KEY_LABELS:
        return KEY_LABELS[token]
    return spaced or text


def _is_primitive(value: Any) -> bool:
    return isinstance(value, (str, int, float, bool)) or value is None


def _inline_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return value.strip()
    return json.dumps(value, ensure_ascii=False)


def _render_fields(data: dict, *, heading_level: int = 3) -> str:
    lines: list[str] = []
    items = [(k, v) for k, v in data.items() if v not in (None, "", [], {})]
    if not items:
        return ""
    for key, value in items:
        label = human_label(str(key))
        if _is_primitive(value):
            lines.append(f"- **{label}**：{_inline_value(value)}")
        elif isinstance(value, list):
            nested = _render_value(value, heading_level=heading_level + 1)
            if nested:
                if all(_is_primitive(x) for x in value):
                    lines.append(f"- **{label}**：{', '.join(_inline_value(x) for x in value)}")
                else:
                    lines.append(f"- **{label}**：\n" + "\n".join(
                        "  " + row if row else row for row in nested.splitlines()))
        elif isinstance(value, dict):
            nested = _render_fields(value, heading_level=heading_level + 1)
            if nested:
                lines.append(f"- **{label}**：\n" + "\n".join(
                    "  " + row if row else row for row in nested.splitlines()))
    return "\n".join(lines)


def _render_value(value: Any, *, heading_level: int = 3) -> str:
    if value is None:
        return ""
    if _is_primitive(value):
        return _inline_value(value)
    if isinstance(value, dict):
        title_key = next((k for k in _TITLE_KEYS
                          if isinstance(value.get(k), str) and value.get(k).strip()), "")
        if title_key:
            title = str(value[title_key]).strip()
            rest = {k: v for k, v in value.items() if k != title_key}
            body = _render_fields(rest, heading_level=heading_level + 1) if rest else ""
            return (f"{'#' * min(6, heading_level)} {title}\n\n{body}".strip())
        return _render_fields(value, heading_level=heading_level)
    if isinstance(value, list):
        if not value:
            return ""
        if all(_is_primitive(item) for item in value):
            return "\n".join(f"- {_inline_value(item)}" for item in value if _inline_value(item))
        blocks: list[str] = []
        for item in value:
            if isinstance(item, dict):
                title_key = next((k for k in _TITLE_KEYS
                                  if isinstance(item.get(k), str) and item.get(k).strip()), "")
                title = str(item[title_key]).strip() if title_key else ""
                rest = {k: v for k, v in item.items()
                        if k != title_key and v not in (None, "", [], {})}
                body = _render_fields(rest, heading_level=heading_level + 1) if rest else ""
                if title:
                    block = f"{'#' * min(6, heading_level)} {title}"
                    if body:
                        block += "\n\n" + body
                    blocks.append(block)
                elif body:
                    blocks.append(body)
                else:
                    blocks.append(f"- {_inline_value(item)}")
            elif isinstance(item, list):
                nested = _render_value(item, heading_level=heading_level + 1)
                if nested:
                    blocks.append("\n".join(f"  {line}" for line in nested.splitlines()))
            else:
                blocks.append(f"- {_inline_value(item)}")
        return "\n\n".join(blocks)
    return _inline_value(value)


def _strip_code_fence(raw: str) -> str:
    text = (raw or "").strip()
    match = re.match(r"^```(?:json|markdown|md)?\s*\n([\s\S]*?)\n```\s*$", text, re.I)
    if match:
        return match.group(1).strip()
    return text


def extract_json(raw: str) -> Any | None:
    """从模型输出中稳健地取出第一段可解析 JSON（支持前后解释与围栏）。"""
    text = _strip_code_fence(raw)
    if not text:
        return None
    candidates = [text]
    for index, char in enumerate(text):
        if char in "{[":
            candidates.append(text[index:])
    decoder = json.JSONDecoder()
    for candidate in candidates:
        try:
            value, _end = decoder.raw_decode(candidate.lstrip())
            if isinstance(value, (dict, list)):
                return value
        except ValueError:
            continue
    return None


def parse_markdown_sections(markdown: str) -> tuple[str, list[dict]]:
    """把 Markdown 拆成通用分节；保留标题层级内的子标题与正文。"""
    text = (markdown or "").strip()
    if not text:
        return "", []
    lines = text.splitlines()
    headings: list[tuple[int, int, str]] = []
    in_fence = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = re.match(r"^(#{1,6})\s+(.+?)\s*#*$", stripped)
        if match:
            headings.append((index, len(match.group(1)), match.group(2).strip()))

    title = ""
    section_headings = [h for h in headings if h[1] >= 2]
    if headings and headings[0][1] == 1:
        title = headings[0][2]
        if not section_headings and len(headings) > 1:
            # 只用一级标题分节时，第一个标题作为文档标题，其余作为分节
            section_headings = headings[1:]
    elif headings and len(headings) > 1 and all(h[1] == 1 for h in headings):
        title = headings[0][2]
        section_headings = headings[1:]

    if section_headings:
        split_level = min(h[1] for h in section_headings)
        starts = [h for h in section_headings if h[1] <= split_level]
        sections: list[dict] = []
        for pos, (line_index, _level, heading_title) in enumerate(starts):
            next_index = starts[pos + 1][0] if pos + 1 < len(starts) else len(lines)
            body = "\n".join(lines[line_index + 1:next_index]).strip()
            sections.append({
                "id": _slug(heading_title, "section"),
                "title": heading_title,
                "markdown": body,
            })
        # 分节前的引言（第一个分节前的正文）保留成一个开头分节
        first_section_line = starts[0][0]
        preamble = "\n".join(lines[:first_section_line]).strip()
        if title and preamble.startswith(f"# {title}"):
            preamble = preamble[len(f"# {title}"):].strip()
        preamble = re.sub(r"^#+\s+.*$", "", preamble, flags=re.M).strip()
        if preamble:
            sections.insert(0, {"id": "overview", "title": "概述", "markdown": preamble})
        return title, sections

    if headings and headings[0][1] == 1:
        title = headings[0][2]
        body = "\n".join(lines[headings[0][0] + 1:]).strip()
        return title, [{"id": _slug(title, "section"), "title": title, "markdown": body}]
    return title, [{"id": "result", "title": "拆解结果", "markdown": text}]


def normalize_evidence(raw: Any, *, index: int = 0) -> dict | None:
    if isinstance(raw, str):
        quote = raw.strip()
        if not quote:
            return None
        return {
            "id": "ev_" + _sha(quote + str(index)),
            "materialId": "",
            "kind": "",
            "slot": "",
            "source": "",
            "quote": quote,
            "start": 0,
            "end": len(quote),
            "locator": {},
        }
    if not isinstance(raw, dict):
        return None
    quote = str(raw.get("quote") or raw.get("text") or raw.get("excerpt") or "").strip()
    if not quote:
        return None
    locator = raw.get("locator") if isinstance(raw.get("locator"), dict) else {}
    start = raw.get("start")
    end = raw.get("end")
    out = {
        "id": str(raw.get("id") or "ev_" + _sha(f"{raw.get('materialId') or ''}|{quote}", 12)),
        "materialId": str(raw.get("materialId") or raw.get("material_id") or ""),
        "kind": str(raw.get("kind") or ""),
        "slot": str(raw.get("slot") or ""),
        "source": str(raw.get("source") or ""),
        "quote": quote,
        "start": int(start) if isinstance(start, (int, float)) else 0,
        "end": int(end) if isinstance(end, (int, float)) else len(quote),
        "locator": locator,
    }
    for key in ("findingId", "dimensionId", "dimensionLabel"):
        if raw.get(key):
            out[key] = str(raw[key])
    if "derived" in raw:
        out["derived"] = bool(raw.get("derived"))
    return out


def normalize_sources(raw: Any) -> list[dict]:
    rows: list[dict] = []
    if isinstance(raw, dict):
        raw = list(raw.values())
    if not isinstance(raw, list):
        return rows
    for index, item in enumerate(raw):
        ev = normalize_evidence(item, index=index)
        if ev and ev["quote"]:
            rows.append(ev)
    return rows


def normalize_ideas(raw: Any) -> list[dict]:
    """把任意 Skill 返回的选题归一成可一键送入选题库的通用结构。"""
    if isinstance(raw, dict):
        raw = list(raw.values())
    if not isinstance(raw, list):
        return []
    rows: list[dict] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            data = {"title": item}
        elif isinstance(item, dict):
            data = item
        else:
            continue
        title = str(data.get("title") or data.get("name") or data.get("idea")
                    or data.get("text") or "").strip()
        if not title:
            continue
        angle = str(data.get("angle") or data.get("why") or data.get("reason")
                    or data.get("note") or "").strip()
        key = f"{title}|{angle}"
        if key in seen:
            continue
        seen.add(key)
        evidence = normalize_sources(
            data.get("evidence") or data.get("sources") or data.get("citations") or [])
        row = {
            "id": str(data.get("id") or "idea_" + _sha(key)),
            "label": str(data.get("label") or ""),
            "title": title,
            "angle": angle,
            "audience": str(data.get("audience") or data.get("targetAudience") or ""),
            "risk": str(data.get("risk") or ""),
            "sourceQuote": str(data.get("sourceQuote") or data.get("source_quote")
                               or data.get("quote") or ""),
            "theme": str(data.get("theme") or ""),
            "note": str(data.get("note") or ""),
            "findingId": str(data.get("findingId") or data.get("finding_id") or ""),
            "evidence": evidence,
            "derived": bool(data.get("derived")),
        }
        rows.append(row)
    return rows


def _normalize_items(raw: Any) -> list[dict]:
    if not isinstance(raw, list):
        return []
    rows: list[dict] = []
    for index, item in enumerate(raw):
        if isinstance(item, str):
            rows.append({"id": f"item_{index}", "title": "", "markdown": item.strip(),
                         "fields": {}, "evidence": []})
            continue
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or item.get("name") or item.get("heading")
                    or item.get("label") or "").strip()
        markdown = ""
        for key in _MARKDOWN_KEYS:
            value = item.get(key)
            if isinstance(value, str) and value.strip():
                markdown = value.strip()
                break
        fields: dict[str, str] = {}
        raw_fields = item.get("fields")
        if isinstance(raw_fields, dict):
            fields = {str(k): _inline_value(v) for k, v in raw_fields.items()
                      if v not in (None, "", [], {})}
        if not markdown:
            rest = {k: v for k, v in item.items()
                    if k not in _TITLE_KEYS and k not in _MARKDOWN_KEYS
                    and k not in {"id", "fields", "evidence", "sources", "citations"}}
            markdown = _render_fields(rest) or _render_fields(fields)
        evidence = normalize_sources(
            item.get("evidence") or item.get("sources") or item.get("citations") or [])
        row = {
            "id": str(item.get("id") or f"item_{index}_" + _sha(title or markdown)),
            "title": title,
            "markdown": markdown,
            "fields": fields,
            "evidence": evidence,
        }
        if title or markdown or fields:
            rows.append(row)
    return rows


def _normalize_section(raw: Any, index: int) -> dict | None:
    if isinstance(raw, str):
        text = raw.strip()
        return {"id": f"section_{index}", "title": f"分节 {index + 1}", "markdown": text} if text else None
    if not isinstance(raw, dict):
        return None
    title = next((str(raw.get(k)).strip() for k in _TITLE_KEYS
                  if isinstance(raw.get(k), str) and str(raw.get(k)).strip()), "")
    if not title:
        title = f"分节 {index + 1}"
    markdown = ""
    for key in _MARKDOWN_KEYS:
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            markdown = value.strip()
            break
    items = _normalize_items(raw.get("items") or raw.get("entries") or raw.get("bullets"))
    if not markdown:
        if items:
            markdown = "\n\n".join(
                ((f"### {item['title']}\n\n" if item["title"] else "") + item["markdown"]).strip()
                for item in items)
        elif isinstance(raw.get("fields"), dict):
            markdown = _render_fields(raw["fields"])
        elif isinstance(raw.get("points") or raw.get("steps"), list):
            markdown = _render_value(raw.get("points") or raw.get("steps"))
        else:
            rest = {k: v for k, v in raw.items()
                    if k not in _TITLE_KEYS and k not in _MARKDOWN_KEYS
                    and k not in {"id", "items", "entries", "bullets", "evidence",
                                  "sources", "citations"}}
            markdown = _render_fields(rest)
    evidence = normalize_sources(
        raw.get("evidence") or raw.get("sources") or raw.get("citations") or [])
    if not markdown and not items and not evidence:
        return None
    section = {
        "id": str(raw.get("id") or _slug(title, f"section-{index}")),
        "title": title,
        "markdown": markdown,
    }
    if items:
        section["items"] = items
    if evidence:
        section["evidence"] = evidence
    return section


def _normalize_sections(raw: Any) -> list[dict]:
    if isinstance(raw, dict):
        items = list(raw.items())
        rows = []
        for index, (key, value) in enumerate(items):
            if isinstance(value, dict) and any(k in value for k in _TITLE_KEYS):
                section = _normalize_section({"title": human_label(str(key)), **value}, index)
            else:
                section = _normalize_section({"title": human_label(str(key)),
                                              "markdown": _render_value(value)}, index)
            if section:
                rows.append(section)
        return rows
    if not isinstance(raw, list):
        return []
    rows = []
    for index, item in enumerate(raw):
        section = _normalize_section(item, index)
        if section:
            rows.append(section)
    return rows


def _sections_to_markdown(title: str, sections: list[dict]) -> str:
    blocks: list[str] = []
    if title:
        blocks.append(f"# {title}")
    for section in sections:
        heading = f"## {section.get('title') or '拆解结果'}"
        body = section.get("markdown") or ""
        blocks.append((heading + ("\n\n" + body if body else "")).strip())
    return "\n\n".join(block for block in blocks if block).strip()


def normalize_skill_output(raw: Any, *, work: dict | None = None,
                           skill: dict | None = None) -> dict:
    """把 Skill 输出（Markdown / 通用 JSON / 任意不同结构 JSON）归一成通用结果。"""
    work = work or {}
    raw_text = raw if isinstance(raw, str) else ""
    parsed = extract_json(raw_text) if raw_text else (raw if isinstance(raw, (dict, list)) else None)
    title = str(work.get("title") or "").strip()
    summary = ""
    sections: list[dict] = []
    full_markdown = ""
    ideas_raw: Any = []
    sources_raw: Any = []
    missing: list[str] = []
    missing_text = ""
    raw_format = "empty"

    if isinstance(parsed, dict):
        raw_format = "json"
        data = parsed
        if isinstance(data.get("result"), dict):
            merged = {**data, **data["result"]}
            data = merged
        title = str(data.get("title") or data.get("workTitle") or title or "拆解结果").strip()
        summary = str(data.get("summary") or data.get("conclusion") or "").strip()
        full_markdown = ""
        for key in ("markdown", "md"):
            if isinstance(data.get(key), str) and data[key].strip():
                full_markdown = data[key].strip()
                break
        raw_sections = data.get("sections")
        if raw_sections is not None:
            sections = _normalize_sections(raw_sections)
        extras = data.get("extras") if isinstance(data.get("extras"), dict) else {}
        ideas_raw = data.get("ideas") if data.get("ideas") is not None else extras.get("ideas")
        sources_raw = (data.get("sources") if data.get("sources") is not None
                       else data.get("evidence") if data.get("evidence") is not None
                       else data.get("citations") if data.get("citations") is not None
                       else extras.get("sources") or extras.get("evidence") or extras.get("citations") or [])
        if data.get("missing") is not None:
            raw_missing = data.get("missing")
            if isinstance(raw_missing, list):
                missing = [str(item).strip() for item in raw_missing if str(item).strip()]
            elif isinstance(raw_missing, str) and raw_missing.strip():
                missing = [raw_missing.strip()]
        missing_text = str(data.get("missingText") or data.get("missing_text") or "").strip()
        if not sections:
            if full_markdown:
                _doc_title, sections = parse_markdown_sections(full_markdown)
            else:
                excluded = {
                    "title", "summary", "conclusion", "markdown", "md", "sections",
                    "ideas", "idea", "extras", "sources", "evidence", "citations",
                    "missing", "missingText", "missing_text", "version", "skill",
                    "sourceSkill", "metadata", "meta", "workTitle",
                }
                custom_sections: list[dict] = []
                for key, value in data.items():
                    if key in excluded or value in (None, "", [], {}):
                        continue
                    rendered = _render_value(value)
                    if not rendered.strip():
                        continue
                    custom_sections.append({
                        "id": _slug(str(key), "section"),
                        "title": human_label(str(key)),
                        "markdown": rendered,
                    })
                # 不同结构但包含若干分段标题时，也按段落拆开以便阅读
                if len(custom_sections) == 1 and "\n## " in custom_sections[0]["markdown"]:
                    _doc_title, split = parse_markdown_sections(custom_sections[0]["markdown"])
                    sections = split or custom_sections
                else:
                    sections = custom_sections
        if not full_markdown:
            full_markdown = _sections_to_markdown(title, sections)
    elif isinstance(parsed, list):
        raw_format = "json"
        title = title or "拆解结果"
        sections = _normalize_sections(parsed)
        if not sections:
            rendered = _render_value(parsed)
            if rendered:
                sections = [{"id": "result", "title": "拆解结果", "markdown": rendered}]
        full_markdown = _sections_to_markdown(title, sections)
    else:
        text = _strip_code_fence(raw_text).strip()
        if text:
            raw_format = "markdown"
            doc_title, sections = parse_markdown_sections(text)
            title = doc_title or title or "拆解结果"
            full_markdown = text
        else:
            title = title or "拆解结果"

    if not sections and full_markdown.strip():
        _doc_title, sections = parse_markdown_sections(full_markdown)
    if summary and not sections:
        sections = [{"id": "summary", "title": "一句话结论", "markdown": summary}]
    if not full_markdown:
        full_markdown = _sections_to_markdown(title, sections)
    if not missing_text and missing:
        missing_text = f"材料不足，无法判断（缺：{'、'.join(missing)}）；请补充缺失材料后再分析"

    ideas = normalize_ideas(ideas_raw)
    sources = normalize_sources(sources_raw)
    if not sources:
        # 分节里附带的证据也汇入来源池
        for section in sections:
            for ev in section.get("evidence") or []:
                normalized = normalize_evidence(ev)
                if normalized and normalized["quote"]:
                    sources.append(normalized)
    available = bool(sections or full_markdown.strip() or summary)
    result = {
        "version": RESULT_VERSION,
        "kind": "structured" if raw_format == "json" else ("markdown" if raw_format == "markdown" else "empty"),
        "available": available,
        "title": title or "拆解结果",
        "summary": summary,
        "markdown": full_markdown.strip(),
        "sections": sections,
        "extras": {
            "ideas": ideas,
            "sources": sources[:60],
        },
        "missing": missing,
        "missingText": missing_text,
        "rawFormat": raw_format,
        "sourceSkill": skill or None,
    }
    return result


def _collect_evidence(rows: Iterable[list[dict] | None]) -> list[dict]:
    out: list[dict] = []
    seen: set[str] = set()
    for group in rows:
        for ev in group or []:
            if not isinstance(ev, dict) or not str(ev.get("quote") or "").strip():
                continue
            key = str(ev.get("id") or f"{ev.get('materialId') or ''}|{ev.get('quote')}")
            if key in seen:
                continue
            seen.add(key)
            normalized = normalize_evidence(ev)
            if normalized:
                out.append(normalized)
    return out


def _default_sections(cards: dict) -> list[dict]:
    summary = cards.get("summary") or {}
    block = cards.get("blockState") or {}
    sections: list[dict] = []

    summary_lines: list[str] = []
    if summary.get("insufficient"):
        summary_lines.append(summary.get("message") or (block.get("summary") or {}).get("message")
                             or "材料不足，无法判断（缺：所需材料）；请补充缺失材料后再分析")
    else:
        summary_lines.append(str(summary.get("text") or "").strip())
    why = summary.get("why") or {}
    for key, label in (("topic", "选题"), ("emotion", "人群情绪"),
                       ("trigger", "触发点"), ("format", "形式")):
        field = why.get(key)
        if not isinstance(field, dict):
            continue
        text = str(field.get("text") or "").strip()
        if text:
            summary_lines.append(f"- **{label}**：{text}")
    sections.append({
        "id": "summary",
        "title": "一句话结论",
        "markdown": "\n".join(line for line in summary_lines if line).strip(),
    })

    elements = cards.get("elements") or []
    if elements:
        blocks = []
        for index, element in enumerate(elements, start=1):
            heading = str(element.get("action") or element.get("text") or "要素").strip()
            lines = [f"### {index}. {heading}"]
            if element.get("why"):
                lines.append(f"- **为什么有效**：{element['why']}")
            if element.get("dimensionLabel"):
                lines.append(f"- **维度**：{element['dimensionLabel']}")
            for ev in element.get("evidence") or []:
                quote = str(ev.get("quote") or "").strip()
                if quote:
                    lines.append(f"- **证据**：「{quote}」")
            blocks.append("\n".join(lines))
        elements_md = "\n\n".join(blocks)
    else:
        elements_md = ((block.get("elements") or {}).get("message")
                       or "材料不足，无法判断（缺：所需材料）；请补充缺失材料后再分析")
    sections.append({"id": "elements", "title": "爆款要素拆解", "markdown": elements_md})

    actions = cards.get("actions") or []
    if actions:
        blocks = []
        for action in actions:
            lines = [
                f"### {action.get('title') or '可复刻动作'}",
                f"- **做法**：{action.get('detail') or ''}",
                f"- **所需材料**：{action.get('materials') or '原文材料'} · **难度**：{action.get('difficulty') or '中'}",
            ]
            for ev in action.get("evidence") or []:
                quote = str(ev.get("quote") or "").strip()
                if quote:
                    lines.append(f"- **证据**：「{quote}」")
            blocks.append("\n".join(lines))
        actions_md = "\n\n".join(blocks)
    else:
        actions_md = ((block.get("actions") or {}).get("message")
                      or "材料不足，无法判断（缺：所需材料）；请补充缺失材料后再分析")
    sections.append({"id": "actions", "title": "可复刻动作", "markdown": actions_md})

    ideas = cards.get("ideas") or []
    if ideas:
        blocks = []
        for idea in ideas:
            lines = [f"### {idea.get('title') or '可复用 idea'}"]
            if idea.get("angle"):
                lines.append(f"- **角度**：{idea['angle']}")
            if idea.get("audience"):
                lines.append(f"- **目标受众**：{idea['audience']}")
            if idea.get("risk"):
                lines.append(f"- **风险**：{idea['risk']}")
            if idea.get("sourceQuote"):
                lines.append(f"- **来源原话**：「{str(idea['sourceQuote'])[:160]}」")
            blocks.append("\n".join(lines))
        ideas_md = "\n\n".join(blocks)
    else:
        ideas_md = ((block.get("ideas") or {}).get("message")
                    or "材料不足，无法判断（缺：所需材料）；请补充缺失材料后再分析")
    sections.append({"id": "ideas", "title": "可复用 idea", "markdown": ideas_md})

    limitations = cards.get("limitations") or []
    limitation_lines = []
    if cards.get("limitationsNote"):
        limitation_lines.append(str(cards["limitationsNote"]))
    if limitations:
        for item in limitations:
            suffix = f"（{item['note']}）" if item.get("note") else ""
            limitation_lines.append(
                f"- [{item.get('dimensionLabel') or '范围'}] {item.get('text') or ''}{suffix}".strip())
    else:
        limitation_lines.append("- 本次没有记录待验证假设。")
    sections.append({
        "id": "limitations",
        "title": "局限说明",
        "markdown": "\n".join(limitation_lines).strip(),
    })
    return sections


def build_default_result(*, work: dict | None, cards: dict, materials: list[dict] | None = None,
                         settings: dict | None = None, skill: dict | None = None,
                         engine: str = "local", fallback_notice: str = "") -> dict:
    """把默认爆款拆解（本地规则或逐维度 Agent）的 cards 归一成通用结果契约。"""
    work = work or {}
    cards = cards or {}
    sections = _default_sections(cards)
    title = str(work.get("title") or "拆解结果").strip()
    summary = str((cards.get("summary") or {}).get("text") or "").strip()
    ideas = normalize_ideas(cards.get("ideas") or [])
    source_groups: list[list[dict] | None] = [
        (cards.get("summary") or {}).get("evidence"),
        *[(row.get("evidence") or []) for row in cards.get("elements") or []],
        *[(row.get("evidence") or []) for row in cards.get("actions") or []],
        *[(row.get("evidence") or []) for row in cards.get("ideas") or []],
        *[(row.get("evidence") or []) for row in cards.get("limitations") or []],
    ]
    sources = _collect_evidence(source_groups)
    markdown = _sections_to_markdown(title, sections)
    missing = list(cards.get("missing") or [])
    missing_text = str(cards.get("missingText") or "").strip()
    if not missing_text and missing:
        missing_text = f"材料不足，无法判断（缺：{'、'.join(missing)}）；请补充缺失材料后再分析"
    result = {
        "version": RESULT_VERSION,
        "kind": "default",
        "available": bool(cards.get("available") or any(
            section.get("markdown") for section in sections)),
        "title": title,
        "summary": summary,
        "markdown": markdown,
        "sections": sections,
        "extras": {
            "ideas": ideas,
            "sources": sources[:60],
        },
        "missing": missing,
        "missingText": missing_text,
        "rawFormat": "default",
        "sourceSkill": skill or {
            "name": DEFAULT_SKILL_NAME,
            "displayName": "爆款拆解",
            "origin": "builtin",
            "isDefault": True,
        },
    }
    if engine == "local":
        result["engine"] = {"id": "local-rule", "callsModel": False}
    if fallback_notice:
        result["fallbackNotice"] = fallback_notice
    return result
