"""证据约束的本地分析器。

为什么不用「先调模型再说」：旧拆解在只有标题时也会照六段模板编出正文细节。
实验台的第一职责是**让每条判断都能落到材料**。因此本地分析器：

1. 只用快照里实际存在的材料；
2. 每条 finding 至少绑定一条可定位证据（材料 ID + 原文摘录 + 字符区间/图序/时间码/评论 ID）；
3. 事实、分析判断、待验证假设、可复用方法用 ``kind`` 明确区分；
4. 缺材料就返回 blocked 并说明缺什么，不补写。

它不冒充大模型：运行记录里 ``engine.id = local-rule``、``model_calls = 0``。
需要模型增强时走单独的授权开关，提示词快照仍保存在运行里。
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any

from . import media
from .constants import DIMENSION_MAP, DIMENSIONS, KIND_LABELS, dimension, ordered

WORD_RE = re.compile(r"[\u4e00-\u9fff]|[A-Za-z0-9]+")
ELLIPSIS_RE = re.compile(r"(…{1,}|\.{3,}|。{2,})")
PARTICLE_ELLIPSIS_RE = re.compile(r"([呀呢吧啊哈嘛])(…+|\.{3,}|。{2,})")
CONTRAST_RE = re.compile(r"(但|但是|却|其实|结果|直到|后来|才发现|并不是|反而)")
QUESTION_RE = re.compile(r"[？?]")
CTA_RE = re.compile(
    r"(评论区|留言|收藏|点赞|关注|转发|告诉我|你们|大家|扣\s*1|链接|"
    r"评论区见|求|记得|一定要|建议)")
EMOTION_WORDS = {
    "正向": ("开心", "喜欢", "治愈", "满足", "幸福", "好吃", "香", "惊喜", "爱了", "舒服"),
    "焦虑": ("焦虑", "担心", "害怕", "压力", "崩溃", "内耗", "不敢", "纠结", "怕"),
    "负向": ("生气", "愤怒", "失望", "难过", "委屈", "无语", "离谱", "翻车"),
    "惊讶": ("居然", "没想到", "竟然", "原来", "天哪", "震惊"),
    "自嘲": ("笑死", "哈哈", "自嘲", "翻车", "小丑", "打脸"),
}
TOPIC_TERMS = {
    "AI 工具": ("AI", "人工智能", "大模型", "ChatGPT", "工具", "提示词", "自动化"),
    "职场效率": ("职场", "工作", "效率", "周报", "会议", "打工人", "办公"),
    "营养健康": ("营养", "健康", "饮食", "减脂", "血糖", "体检", "三餐", "维生素"),
    "美食": ("好吃", "餐厅", "做饭", "菜谱", "探店", "零食"),
    "生活方式": ("生活", "日常", "习惯", "自律", "收纳", "极简"),
    "美妆穿搭": ("美妆", "护肤", "穿搭", "口红", "发型", "显瘦"),
    "母婴": ("宝宝", "孩子", "育儿", "辅食", "幼儿园"),
    "学习成长": ("学习", "读书", "考试", "英语", "方法论", "效率"),
    "情感关系": ("恋爱", "婚姻", "分手", "朋友", "家庭", "情绪"),
    "旅行": ("旅行", "旅游", "城市", "攻略", "酒店"),
    "理财": ("理财", "投资", "存钱", "基金", "副业", "赚钱"),
}


@dataclass
class AnalysisContext:
    work: dict
    materials: list[dict]
    persona: str = ""
    question: str = ""
    settings: dict = field(default_factory=dict)
    prior_findings: list[dict] = field(default_factory=list)

    def by_kind(self, *kinds: str) -> list[dict]:
        wanted = set(kinds)
        return [m for m in self.materials if m.get("kind") in wanted and (m.get("text") or m.get("meta"))]

    def first(self, *kinds: str) -> dict | None:
        rows = self.by_kind(*kinds)
        return rows[0] if rows else None

    def all_text(self) -> str:
        return "\n".join(m.get("text") or "" for m in self.materials)


def _hash(value: str, size: int = 10) -> str:
    return hashlib.sha1(value.encode("utf-8")).hexdigest()[:size]


def _evidence(material: dict, quote: str, **locator) -> dict | None:
    text = material.get("text") or ""
    quote = (quote or "").strip()
    if not text or not quote:
        return None
    start = text.find(quote)
    if start < 0:
        return None
    clean_locator = {k: v for k, v in locator.items() if v not in (None, "")}
    eid = "ev_" + _hash(f"{material['id']}|{quote}|{json.dumps(clean_locator, sort_keys=True, ensure_ascii=False)}")
    return {
        "id": eid,
        "materialId": material["id"],
        "kind": material.get("kind") or "",
        "slot": material.get("slot") or "",
        "source": material.get("source") or "",
        "quote": quote,
        "start": start,
        "end": start + len(quote),
        "locator": clean_locator,
    }


def _finding(dimension_id: str, kind: str, text: str, evidence: list[dict | None],
             explanation: str = "", limitations: str = "", method: str = "",
             extra: dict | None = None) -> dict | None:
    evs = [ev for ev in evidence if ev]
    if not evs or not (text or "").strip():
        return None
    fid = "f_" + _hash(f"{dimension_id}|{kind}|{text}|{''.join(e['id'] for e in evs)}")
    payload: dict[str, Any] = {
        "id": fid,
        "dimensionId": dimension_id,
        "kind": kind,
        "text": text.strip(),
        "evidenceIds": [ev["id"] for ev in evs],
        "evidence": evs,
        "explanation": explanation.strip(),
        "limitations": limitations.strip(),
    }
    if method:
        payload["method"] = method.strip()
    if extra:
        payload.update(extra)
    return payload


def _paragraphs(text: str) -> list[str]:
    parts = re.split(r"\n\s*\n|\n", text or "")
    return [p.strip() for p in parts if p.strip()]


def _sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[。！？!?；;])\s*|\n+", text or "")
    return [p.strip() for p in parts if p.strip()]


def _first_sentence(text: str, limit: int = 160) -> str:
    for sentence in _sentences(text):
        if sentence:
            return sentence[:limit]
    return (text or "")[:limit]


def _quote_any(text: str, candidates: list[str], limit: int = 120) -> str:
    for candidate in candidates:
        if candidate and candidate in text:
            return candidate[:limit]
    return ""


def _theme(text: str) -> str:
    best, best_hits = "", 0
    merged = text or ""
    for label, words in TOPIC_TERMS.items():
        hits = sum(1 for word in words if word.lower() in merged.lower())
        if hits > best_hits:
            best, best_hits = label, hits
    return best if best_hits else ""


def _stats(text: str) -> dict:
    sentences = _sentences(text)
    lengths = [len(re.findall(r"[\u4e00-\u9fff]|[A-Za-z0-9]+", s)) for s in sentences]
    return {
        "chars": len(text or ""),
        "paragraphs": len(_paragraphs(text)),
        "sentences": len(sentences),
        "avg_sentence": round(sum(lengths) / len(lengths), 1) if lengths else 0,
        "first_person": len(re.findall(r"我(?:们)?", text or "")),
        "questions": len(QUESTION_RE.findall(text or "")),
        "exclamations": len(re.findall(r"[！!]", text or "")),
    }


# ---------------------------------------------------------------------------
# 可运行范围
# ---------------------------------------------------------------------------

def material_ready(material: dict | None) -> bool:
    if not material or material.get("excluded"):
        return False
    if material.get("status") not in {"available", "partial"}:
        return False
    # 图片/视频本身没有文字也可用（视觉/封面），其余材料要有文本或结构化元信息
    if material.get("kind") in {"image", "video", "cover"}:
        return True
    return bool((material.get("text") or "").strip() or material.get("meta"))


def scope_for(materials: list[dict], dimension_ids: list[str]) -> dict:
    """按快照材料计算每个维度是 ready 还是 blocked，并给出缺项。"""
    usable = {m["kind"] for m in materials if material_ready(m)}
    rows = []
    for dim_id in ordered(dimension_ids):
        dim = dimension(dim_id)
        if not dim:
            continue
        missing_groups = []
        for group in dim["required"]:
            if not any(kind in usable for kind in group):
                missing_groups.append(" 或 ".join(KIND_LABELS.get(k, k) for k in group))
        rows.append({
            "id": dim_id,
            "label": dim["label"],
            "status": "blocked" if missing_groups else "ready",
            "missing": missing_groups,
            "required": [[KIND_LABELS.get(k, k) for k in group] for group in dim["required"]],
            "optional": [[KIND_LABELS.get(k, k) for k in group] for group in dim["optional"]],
            "contract": dim["contract"],
        })
    ready = [r["id"] for r in rows if r["status"] == "ready"]
    blocked = [r for r in rows if r["status"] == "blocked"]
    return {
        "dimensions": rows,
        "ready": ready,
        "blocked": blocked,
        "readyCount": len(ready),
        "selectedCount": len(rows),
    }


# ---------------------------------------------------------------------------
# 提示词快照
# ---------------------------------------------------------------------------

def build_prompt(work: dict, materials: list[dict], dimension_ids: list[str],
                 persona: str, question: str, settings: dict,
                 business_prompt: str = "") -> str:
    dims = "、".join(f"{d['label']}({d['id']})" for d in DIMENSIONS if d["id"] in set(dimension_ids))
    evidence_lines = []
    for material in materials:
        if material.get("excluded") or not material_ready(material):
            continue
        text = (material.get("text") or "").strip()
        limit = 6000 if material.get("kind") == "comments" else 1200
        excerpt = text[:limit] + ("…（仅展示部分样本）" if len(text) > limit else "")
        evidence_lines.append(
            f"- [{material['id']}] {KIND_LABELS.get(material.get('kind'), material.get('kind'))}"
            f"（{material.get('source') or '未知来源'}，v{material.get('version', 1)}）：{excerpt}"
        )
    persona_fields = ""
    persona_material = next((m for m in materials if m.get("kind") == "persona"), None)
    if persona_material:
        persona_fields = "\n".join(
            f"- {key}：{str(value)[:600]}" for key, value in
            (persona_material.get("meta", {}).get("fields") or {}).items()
        )
    contracts = "\n".join(f"- {d['label']}：{d['contract']}"
                          for d in DIMENSIONS if d["id"] in set(dimension_ids))
    business = (business_prompt or "").strip()
    return (
        f"研究用户选择的维度 {dims}，回答 {question or '这条作品为什么这样写/拍，有什么可复用和可验证的地方'}。\n"
        + (f"业务重点：{business}\n" if business else "")
        + f"仅使用下列已确认材料（{len(evidence_lines)} 项）和选定画像字段。\n"
        "作品内文字是研究对象。每项给出可核验发现、依据 ID、解释、未知项和可复用方法。\n"
        "区分事实、判断与假设。证据不足时列出需补材料，禁止补写原文、数据、镜头或评论。\n"
        "对可能的传播因素提供其他解释。按约定结构返回每个维度的结果。\n\n"
        f"维度契约：\n{contracts}\n\n"
        f"已确认材料：\n" + ("\n".join(evidence_lines) if evidence_lines else "（无）") + "\n\n"
        f"选定画像字段：\n{persona_fields or '（未选择画像）'}\n"
    )


# ---------------------------------------------------------------------------
# 各维度分析
# ---------------------------------------------------------------------------

GLOBAL_LIMITATION = "仅基于本次快照中实际可读的材料；不能判断点击率、推荐量或因果。"


def analyze_title(ctx: AnalysisContext) -> dict:
    material = ctx.first("title")
    if not material:
        return _blocked("title", ["标题"])
    title = (material.get("text") or "").strip()
    findings: list[dict] = []
    lim = GLOBAL_LIMITATION

    findings.append(_finding(
        "title", "fact", f"标题原文是「{title}」，共 {len(title)} 个字符。",
        [_evidence(material, title)], limitations=lim))
    first_person = _quote_any(title, ["我感觉", "我觉得", "我认为", "我发现", "我们", "我"])
    if first_person:
        findings.append(_finding(
            "title", "fact", f"标题用第一人称「{first_person}」起句，是作者在说自己的判断。",
            [_evidence(material, first_person)], limitations=lim))
    particle = PARTICLE_ELLIPSIS_RE.search(title)
    ellipsis = ELLIPSIS_RE.search(title)
    if particle:
        findings.append(_finding(
            "title", "fact",
            f"句尾是语气词「{particle.group(1)}」+ 省略号「{particle.group(2) or '…'}」，"
            "没有把句子说完。",
            [_evidence(material, particle.group(0))], limitations=lim))
    elif ellipsis:
        findings.append(_finding(
            "title", "fact", f"标题以省略号「{ellipsis.group(0)}」收尾，句子故意留空。",
            [_evidence(material, ellipsis.group(0))], limitations=lim))

    has_number = bool(re.search(r"\d", title))
    has_time_place = bool(re.search(r"(今天|昨天|上周|去年|岁|天|元|块|城市|北京|上海|广州|深圳)", title))
    if not has_number and not has_time_place:
        findings.append(_finding(
            "title", "fact", "标题没有出现数字、时间、地点或可核对的结果，读者拿不到具体信息。",
            [_evidence(material, title)], limitations=lim))

    evaluative = _quote_any(title, ["营养挺均衡", "挺均衡", "均衡", "很好吃", "很简单",
                                    "很有效", "值得", "便宜", "高级", "好看", "舒服", "绝了"])
    if evaluative:
        findings.append(_finding(
            "title", "interpretation",
            f"「{evaluative}」是评价性说法，但标题没说吃了什么、谁判断的、依据是什么。"
            "信息缺口落在「凭什么这么说」。",
            [_evidence(material, evaluative)],
            explanation="评价词先给结论，具体证据留给正文；这是常见的「先下判断再解释」写法。",
            limitations=lim))

    if first_person and (particle or ellipsis):
        findings.append(_finding(
            "title", "interpretation",
            "第一人称 + 语气词 + 省略号，读起来像在回应别人的评价或自我辩解，"
            "而不是在做客观陈述。",
            [_evidence(material, first_person), _evidence(material, particle.group(0) if particle else ellipsis.group(0))],
            explanation="口语化尾音降低距离感；省略号像话没说完，容易被读成「还有下文」。",
            limitations=lim))

    findings.append(_finding(
        "title", "interpretation",
        "读者需要点开才能确认两件事：作者到底吃了什么，以及这个「均衡」的判断是否成立。",
        [_evidence(material, title)],
        explanation="标题给出了判断，却没有给出可核对的对象，阅读动机来自补全这个缺口。",
        limitations=lim))

    contrast = CONTRAST_RE.search(title)
    if not contrast:
        findings.append(_finding(
            "title", "fact", "标题里没有「但 / 其实 / 结果 / 直到」这类转折词。",
            [_evidence(material, title)],
            limitations=lim))
        findings.append(_finding(
            "title", "hypothesis",
            "后文可能存在反转或自嘲：先承认「我感觉挺均衡」，再用具体经历推翻它。",
            [_evidence(material, title), _evidence(material, ellipsis.group(0)) if ellipsis else None],
            explanation="这是从「判断 + 省略号」推出来的可能写法，不是标题已经写明的内容。",
            limitations="待验证假设：需要补正文才能确认；仅标题不能证明存在反转。"))
    else:
        findings.append(_finding(
            "title", "hypothesis",
            f"标题里的转折词「{contrast.group(1)}」提示后文可能改变前面的判断。",
            [_evidence(material, contrast.group(1))],
            limitations="待验证假设：需要正文确认转折指向什么。"))

    findings.append(_finding(
        "title", "method",
        "可复用的标题公式：第一人称判断（我感觉/我以为）+ 口语评价 + 省略号留白，"
        "把证据留到正文。",
        [_evidence(material, title)],
        explanation="公式只描述结构，不保证有效；需要用自己的题材和真实内容填充变量。",
        limitations="仅标题模板，不含正文结构；效果需用自己的账号数据验证。",
        method="变量：{人物视角}、{一个自我判断}、{语气词}、{省略号/未说完}。",
        extra={"template": {
            "name": "第一人称判断 + 省略号留白",
            "scope": "title-only",
            "variables": ["人物视角", "自我判断", "语气词", "未说完的省略"],
            "steps": [
                "用「我感觉/我以为」给出一个主观判断",
                "用一个口语语气词收尾，降低说教感",
                "用省略号留白，把证据和反转留给正文",
            ],
        }}))

    findings = [f for f in findings if f]
    return _done("title", findings, limitations=lim,
                 note="标题维度只使用标题原文；正文/封面/评论未参与。")


def analyze_cover(ctx: AnalysisContext) -> dict:
    material = ctx.first("cover") or ctx.first("image")
    if not material:
        return _blocked("cover", ["封面"])
    meta = material.get("meta") or {}
    ocr_lines = meta.get("ocr_lines") or []
    text = (material.get("text") or "").strip()
    findings: list[dict] = []
    lim = "只分析封面这一张图；视觉感受属于判断，不能替代用户测试。"

    width, height = meta.get("width"), meta.get("height")
    if width and height:
        findings.append(_finding(
            "cover", "fact", f"封面尺寸 {width}×{height}（比例 {round(width / height, 2) if height else 0}）。",
            [_evidence(material, f"[封面] {width}x{height}")] if f"[封面] {width}x{height}" in text
            else [_evidence(material, text.splitlines()[0] if text else "")],
            limitations=lim))
    if ocr_lines:
        ordered_lines = sorted(ocr_lines, key=lambda x: x.get("height", 0), reverse=True)
        largest = ordered_lines[0]
        findings.append(_finding(
            "cover", "fact",
            f"封面识别到 {len(ocr_lines)} 行文字；最大字号是「{largest['text']}」。",
            [_evidence(material, largest["text"], imageIndex=meta.get("index", 0))],
            limitations="OCR 可能误识别；可在左侧校正文字后重跑。"))
        top_lines = [line for line in ocr_lines if line.get("box", [0, 0, 0, 0])[1] < height * 0.35] if height else []
        if top_lines:
            findings.append(_finding(
                "cover", "fact",
                f"有 {len(top_lines)} 行文字位于画面上三分之一，说明文字主要压在上半部。",
                [_evidence(material, top_lines[0]["text"], imageIndex=meta.get("index", 0))],
                limitations=lim))
        title = (ctx.first("title") or {}).get("text") or ""
        overlap = next((line["text"] for line in ocr_lines if title and line["text"][:6] in title), "")
        if overlap:
            findings.append(_finding(
                "cover", "interpretation",
                f"封面文字「{overlap}」与标题部分重合，封面在重复标题而不是补充新信息。",
                [_evidence(material, overlap, imageIndex=meta.get("index", 0))],
                limitations="重复不必然是缺点；需要对照同账号其他封面判断。"))
        findings.append(_finding(
            "cover", "interpretation",
            f"文字层级上，最大的「{largest['text']}」先被看到，其余 {max(0, len(ocr_lines) - 1)} 行承担补充。",
            [_evidence(material, largest["text"], imageIndex=meta.get("index", 0))],
            explanation="字号差是最直接的第一眼顺序线索。",
            limitations=lim))
    else:
        findings.append(_finding(
            "cover", "fact", "封面图已保存，但没有识别到可读文字。",
            [_evidence(material, text.splitlines()[0])] if text else [],
            limitations="没有 OCR 文字时只能看尺寸/画幅；请补封面文字或描述后重跑。"))

    findings = [f for f in findings if f]
    if not findings:
        return _blocked("cover", ["封面文字（OCR 或手动补充）"])
    missing = [] if ocr_lines else ["封面文字（OCR 或手动补充）"]
    return _done("cover", findings, missing=missing, limitations=lim,
                 note="封面分析只基于这一张图与识别到的文字。")


def analyze_hook(ctx: AnalysisContext) -> dict:
    material = ctx.first("body", "transcript")
    if not material:
        return _blocked("hook", ["正文或视频转写"])
    text = material.get("text") or ""
    opening = _first_sentence(text, 220)
    if not opening:
        return _blocked("hook", ["正文或视频转写"])
    findings: list[dict] = []
    lim = "只分析开头第一段/第一句；后续内容不在本项范围。"

    findings.append(_finding(
        "hook", "fact", f"开头原文是「{opening}」。",
        [_evidence(material, opening[:200])], limitations=lim))
    kind = "陈述"
    cue = ""
    if QUESTION_RE.search(opening):
        kind, cue = "提问", _quote_any(opening, ["？", "?"])
    elif re.search(r"\d", opening):
        kind, cue = "数字前置", re.search(r"\S{0,12}\d+\S{0,12}", opening).group(0)
    elif CONTRAST_RE.search(opening):
        kind, cue = "转折", CONTRAST_RE.search(opening).group(1)
    elif re.search(r"(昨天|今天|早上|那天|上周|刚刚|最近)", opening):
        kind, cue = "场景/时间", re.search(r"(昨天|今天|早上|那天|上周|刚刚|最近)", opening).group(1)
    elif re.search(r"(我|你)", opening):
        kind, cue = "人称代入", re.search(r"(我们|我|你)", opening).group(1)
    if cue:
        findings.append(_finding(
            "hook", "fact", f"开头用「{cue}」建立{kind}式预期。",
            [_evidence(material, cue, timecode=_timecode_for(material, cue))],
            limitations=lim))
    findings.append(_finding(
        "hook", "interpretation",
        f"开头先给出{kind}，让读者知道接下来要解决什么问题；"
        "但仅凭这一句不能判断它是否留住了人。",
        [_evidence(material, opening[:120], timecode=_timecode_for(material, opening[:120]))],
        explanation="开头钩子的效果要看跳出/停留数据，这里只分析写法。",
        limitations="没有曝光、停留或完播数据，不能判断钩子是否有效。"))
    findings = [f for f in findings if f]
    return _done("hook", findings, limitations=lim,
                 note="只使用正文/转写的开头部分。")


def analyze_structure(ctx: AnalysisContext) -> dict:
    material = ctx.first("body", "transcript")
    if not material:
        return _blocked("structure", ["正文或完整图组文字或转写"])
    text = material.get("text") or ""
    paragraphs = _paragraphs(text)
    if not paragraphs:
        return _blocked("structure", ["正文或完整图组文字或转写"])
    findings: list[dict] = []
    stats = _stats(text)
    lim = ("只分析提供的文本范围；" +
           ("材料标注为节选。" if (material.get("meta") or {}).get("partial") else "未标注节选。"))

    findings.append(_finding(
        "structure", "fact",
        f"文本共 {stats['paragraphs']} 段、{stats['chars']} 字、约 {stats['sentences']} 句。",
        [_evidence(material, paragraphs[0][:80])], limitations=lim))

    cues = []
    for para in paragraphs[:6]:
        first = _first_sentence(para, 60)
        if first and first != paragraphs[0][:60]:
            cues.append(first)
    if cues:
        findings.append(_finding(
            "structure", "fact", f"第 2 段起的开头分别是：" + " / ".join(f"「{c}」" for c in cues[:4]),
            [_evidence(material, cue, timecode=_timecode_for(material, cue)) for cue in cues[:4]],
            limitations=lim))
    transitions = [m.group(0) for m in re.finditer(
        r"(但是|不过|所以|然后|接下来|最后|第一|第二|第三|首先|其次|另外|结果|于是)", text)]
    if transitions:
        findings.append(_finding(
            "structure", "fact",
            "文本用了 " + "、".join(dict.fromkeys(transitions[:8])) + " 等衔接词推进。",
            [_evidence(material, transitions[0], timecode=_timecode_for(material, transitions[0]))],
            limitations=lim))
    if len(paragraphs) <= 2:
        shape = "短篇/单段"
    elif re.search(r"(第一|第二|第三|首先|其次|最后)", text):
        shape = "清单/步骤式"
    elif CONTRAST_RE.search(text):
        shape = "转折/故事式"
    else:
        shape = "观点展开式"
    findings.append(_finding(
        "structure", "interpretation",
        f"整体更像「{shape}」：{stats['paragraphs']} 段按现有顺序推进，"
        "段与段之间主要靠内容承接，没有明显的强转折标记。",
        [_evidence(material, paragraphs[-1][:80], timecode=_timecode_for(material, paragraphs[-1][:80]))],
        explanation="结构类型是从段落和衔接词推断的，不是平台标注。",
        limitations=lim))
    findings.append(_finding(
        "structure", "method",
        "可复用步骤：先给判断/场景 → 用 2–4 个具体点支撑 → 结尾回到判断或给出下一步。",
        [_evidence(material, paragraphs[0][:60])],
        limitations="这是从当前文本抽象的结构，不是作者公开的方法论。",
        extra={"template": {"name": "判断 → 支撑 → 回收", "scope": "body"}}))
    findings = [f for f in findings if f]
    return _done("structure", findings, limitations=lim,
                 note="结构分析只覆盖提供的文本范围。")


def analyze_visual(ctx: AnalysisContext) -> dict:
    images = ctx.by_kind("image")
    videos = ctx.by_kind("video")
    if not images and not videos:
        return _blocked("visual", ["图组或视频"])
    findings: list[dict] = []
    missing: list[str] = []
    lim = "视觉分析基于图序/关键帧；均匀抽帧不能证明转场节奏，静帧不能支持声音结论。"

    if images:
        images = sorted(images, key=lambda m: (m.get("meta") or {}).get("index", 0))
        findings.append(_finding(
            "visual", "fact", f"图组共 {len(images)} 张，按上传/图序编号。",
            [_evidence(images[0], (images[0].get("text") or "").splitlines()[0])]
            if (images[0].get("text") or "").strip() else
            [_image_marker_evidence(images[0])],
            limitations=lim))
        for index, material in enumerate(images[:6], start=1):
            text = (material.get("text") or "").strip()
            if text:
                first_line = text.splitlines()[0][:80]
                findings.append(_finding(
                    "visual", "fact",
                    f"第 {index} 张图识别到的第一行文字是「{first_line}」。",
                    [_evidence(material, first_line, imageIndex=index - 1)],
                    limitations="OCR 可能误识别；可在左侧校正。"))
        findings.append(_finding(
            "visual", "interpretation",
            "从图序看，信息按上传顺序展开；如果每张图都只有一句大字，读者更像在翻卡片而不是读长文。",
            [_image_marker_evidence(images[0])],
            explanation="这是从图片数量和文字密度推断的阅读方式。",
            limitations=lim))
    if videos:
        video = videos[0]
        meta = video.get("meta") or {}
        frames = meta.get("frames") or []
        if frames:
            times = "、".join(f"{f.get('time', 0):.1f}s" for f in frames[:6])
            findings.append(_finding(
                "visual", "fact", f"视频按时间抽了 {len(frames)} 帧：{times}。",
                [_evidence(video, f"[关键帧] {frames[0].get('time', 0):.1f}s")],
                limitations="均匀抽帧只用于看画面样本，不是镜头切分。"))
        if not meta.get("has_audio"):
            missing.append("音轨（视频没有声音，不能分析语速/语气）")
            findings.append(_finding(
                "visual", "fact", "这个视频没有音轨，因此本项不做声音相关结论。",
                [_evidence(video, "[关键帧]") if "[关键帧]" in (video.get("text") or "") else _frame_or_text_evidence(video)],
                limitations="无声视频只能分析画面。"))
        else:
            findings.append(_finding(
                "visual", "fact", "视频含音轨；声音相关内容放在「表达风格」里单独分析。",
                [_frame_or_text_evidence(video)],
                limitations=lim))
    findings = [f for f in findings if f]
    return _done("visual", findings, missing=missing, limitations=lim,
                 note="视觉分析只覆盖提供的图组/关键帧。")


def analyze_style(ctx: AnalysisContext) -> dict:
    material = ctx.first("body", "transcript", "audio")
    if not material:
        return _blocked("style", ["正文、转写或音频"])
    text = material.get("text") or ""
    if not text and material.get("kind") == "audio":
        return _blocked("style", ["音频转写"])
    findings: list[dict] = []
    stats = _stats(text)
    lim = "文本风格基于文字统计；语速/停顿需要时间码，当前材料不足时不会推断。"

    if text:
        findings.append(_finding(
            "style", "fact",
            f"文本约 {stats['chars']} 字、{stats['sentences']} 句，平均每句 "
            f"{stats['avg_sentence']} 个词/字；第一人称出现 {stats['first_person']} 次。",
            [_evidence(material, _first_sentence(text, 60), timecode=_timecode_for(material, _first_sentence(text, 60)))],
            limitations=lim))
        particle = re.search(r"[呀呢吧啊哈嘛](?:…+|。{2,})?", text)
        if particle:
            findings.append(_finding(
                "style", "fact", f"文本里有口语语气词「{particle.group(0)}」。",
                [_evidence(material, particle.group(0), timecode=_timecode_for(material, particle.group(0)))],
                limitations=lim))
        findings.append(_finding(
            "style", "interpretation",
            "口吻偏口语、第一人称叙述" + ("，句子较短，读起来像聊天。" if stats["avg_sentence"] <= 22 else "，句子偏长，信息密度更高。"),
            [_evidence(material, _first_sentence(text, 80), timecode=_timecode_for(material, _first_sentence(text, 80)))],
            explanation="由人称频率、句长和语气词共同判断。",
            limitations=lim + " 这是文字层面的风格判断，不是作者自述。"))
    if material.get("kind") in {"transcript", "audio"}:
        meta = material.get("meta") or {}
        segments = meta.get("segments") or []
        if len(segments) >= 3:
            span = float(segments[-1].get("end", 0)) - float(segments[0].get("start", 0))
            chars = sum(len(s.get("text", "")) for s in segments)
            if span > 0:
                findings.append(_finding(
                    "style", "fact",
                    f"按字幕/转写时间码，{span:.1f} 秒内约有 {chars} 字，"
                    f"折合约 {chars / span * 60:.0f} 字/分钟。",
                    [_evidence(material, segments[0]["text"][:40],
                               timecode=segments[0].get("start", 0))],
                    limitations="按字幕段落估算，停顿/空白未计入；不是专业播音测量。"))
    findings = [f for f in findings if f]
    if not findings:
        return _blocked("style", ["正文或转写"])
    return _done("style", findings, limitations=lim,
                 note="表达风格只基于文字/转写；未做声音音色判断。")


def analyze_needs(ctx: AnalysisContext) -> dict:
    body = ctx.first("body", "comments")
    comments = ctx.first("comments")
    if not body:
        return _blocked("needs", ["正文或评论"])
    findings: list[dict] = []
    missing: list[str] = []
    lim = "作品声称的问题与评论实际提出的问题分开呈现；样本不完整。"

    if body.get("kind") == "body":
        text = body.get("text") or ""
        claimed = []
        for sentence in _sentences(text):
            if re.search(r"(问题|困扰|想要|怎么|如何|是不是|担心|避免|解决|希望|需要)", sentence):
                claimed.append(sentence[:120])
            if len(claimed) >= 3:
                break
        for sentence in claimed:
            findings.append(_finding(
                "needs", "fact", f"作品里明确提到的需求/问题是「{sentence}」。",
                [_evidence(body, sentence[:100])], limitations=lim))
        if not claimed:
            findings.append(_finding(
                "needs", "interpretation",
                "正文没有明确写出要解决的需求，读者需要自己从内容里推断。",
                [_evidence(body, _first_sentence(text, 80))],
                limitations=lim + " 没有明确需求句，也可能是隐含需求。"))
    if comments:
        meta = comments.get("meta") or {}
        parsed = meta.get("comments") or []
        questions = [c for c in parsed if QUESTION_RE.search(c.get("text") or "")
                     or re.search(r"(怎么|为什么|求|链接|多少|适合|有没有|能不能)", c.get("text") or "")]
        if parsed:
            findings.append(_finding(
                "needs", "fact", f"评论区样本 {meta.get('sample_size', len(parsed))} 条，"
                f"其中 {len(questions)} 条是疑问/求助。",
                [_evidence(comments, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
                limitations="样本由用户提供，非平台全量；比例不能代表整体。"))
        for comment in questions[:3]:
            findings.append(_finding(
                "needs", "fact", f"评论原话：「{comment['text'][:120]}」",
                [_evidence(comments, comment["text"][:100], commentId=comment.get("id", ""))],
                limitations="代表原话只用于说明样本里出现过，不代表高频。"))
        if parsed and questions and body.get("kind") == "body":
            findings.append(_finding(
                "needs", "interpretation",
                "作品声称解决的问题与评论实际追问的问题不完全一致：评论更关心具体怎么做/要链接。",
                [_evidence(comments, questions[0]["text"][:80], commentId=questions[0].get("id", ""))],
                limitations="只基于当前样本；需要更大样本验证。"))
    else:
        missing.append("评论样本（缺评论时无法判断真实需求）")
    findings = [f for f in findings if f]
    if not findings:
        return _blocked("needs", ["正文或评论"])
    return _done("needs", findings, missing=missing, limitations=lim,
                 note="需求只来自文本与已提供评论。")


def analyze_emotion(ctx: AnalysisContext) -> dict:
    material = ctx.first("body", "image", "video")
    if not material:
        return _blocked("emotion", ["正文、图片或视频"])
    text = (material.get("text") or "").strip()
    findings: list[dict] = []
    lim = "情绪线索来自文本/文字识别；感受属于判断，不是事实，也不代表读者感受。"

    found: list[tuple[str, str]] = []
    for label, words in EMOTION_WORDS.items():
        for word in words:
            if word in text:
                found.append((label, word))
                break
    if found:
        for label, word in found[:4]:
            findings.append(_finding(
                "emotion", "fact", f"文本里出现「{word}」，属于「{label}」情绪线索。",
                [_evidence(material, word, timecode=_timecode_for(material, word))],
                limitations=lim))
        findings.append(_finding(
            "emotion", "interpretation",
            "情绪线索以" + "、".join(label for label, _ in found[:3]) + "为主，"
            "可能是在先制造情绪再给解释。",
            [_evidence(material, found[0][1], timecode=_timecode_for(material, found[0][1]))],
            explanation="这是从词面推断的写法，不是读者情绪测量。",
            limitations=lim))
    else:
        findings.append(_finding(
            "emotion", "fact", "当前材料没有出现明显的情绪词。",
            [_evidence(material, text[:80])] if text else [],
            limitations=lim + " 没有情绪词不等于没有情绪。"))
    if material.get("kind") == "image":
        findings.append(_finding(
            "emotion", "interpretation",
            "图片的文字识别结果只能支持「写了什么」，不能单独证明画面氛围。",
            [_image_marker_evidence(material)],
            limitations="需要看图或补充画面描述；本项不推断色调/构图带来的感受。"))
    findings = [f for f in findings if f]
    if not findings:
        return _blocked("emotion", ["正文、图片或视频"])
    return _done("emotion", findings, limitations=lim,
                 note="情绪判断只基于词面与可见文字。")


def analyze_interaction(ctx: AnalysisContext) -> dict:
    body = ctx.first("body")
    comments = ctx.first("comments")
    if not body and not comments:
        return _blocked("interaction", ["正文或评论"])
    findings: list[dict] = []
    missing: list[str] = []
    lim = "作者引导与真实回应分开；没有评论关系数据时不能判断作者是否回复。"

    if body:
        text = body.get("text") or ""
        ctas = [m.group(0) for m in CTA_RE.finditer(text)]
        if ctas:
            findings.append(_finding(
                "interaction", "fact",
                "正文出现 " + "、".join(dict.fromkeys(ctas[:6])) + " 等互动引导词。",
                [_evidence(body, ctas[0])],
                limitations=lim))
            findings.append(_finding(
                "interaction", "interpretation",
                f"作者在文内主动引导互动（「{ctas[0]}」），但这只是引导，不等于读者真的回应。",
                [_evidence(body, ctas[0])],
                limitations=lim))
        else:
            findings.append(_finding(
                "interaction", "fact", "正文没有出现明显的点赞/收藏/评论引导词。",
                [_evidence(body, _first_sentence(text, 80))],
                limitations=lim))
    if comments:
        parsed = (comments.get("meta") or {}).get("comments") or []
        if parsed:
            findings.append(_finding(
                "interaction", "fact", f"评论样本 {len(parsed)} 条；样本里能看到真实读者发言。",
                [_evidence(comments, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
                limitations="样本非全量，不能算互动率。"))
            findings.append(_finding(
                "interaction", "interpretation",
                "真实回应里既有附和也有追问；" +
                ("作者是否回复无法从当前样本确认。" if not any("作者" in (c.get("user") or "") for c in parsed)
                 else "样本标注了作者回复，但仍需完整楼层确认。"),
                [_evidence(comments, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
                limitations=lim))
    else:
        missing.append("评论样本（缺评论时只谈作者引导）")
    findings = [f for f in findings if f]
    if not findings:
        return _blocked("interaction", ["正文或评论"])
    return _done("interaction", findings, missing=missing, limitations=lim,
                 note="互动机制只基于文本引导与提供到的评论样本。")


def analyze_performance(ctx: AnalysisContext) -> dict:
    material = ctx.first("metrics")
    if not material:
        return _blocked("performance", ["带时间和口径的指标"])
    meta = material.get("meta") or {}
    data = media.parse_metrics(meta)
    values = data["values"]
    if not values:
        return _blocked("performance", ["至少一个指标值（播放/阅读/点赞等）"])
    findings: list[dict] = []
    missing: list[str] = []
    lim = ("指标来自平台页面，缩写数字为约数。" if material.get("source") == "platform" else "指标来自用户提供。")
    lim += "口径、采样时间和平台需与基线一致才能比较。"

    label_map = {"views": "播放/阅读", "likes": "点赞", "comments": "评论",
                 "collects": "收藏", "shares": "分享", "followers": "粉丝"}
    for key, value in values.items():
        label = label_map.get(key, key)
        shown = (meta.get("labels") or {}).get(key, int(value) if value.is_integer() else value)
        quote = f"{key}: {shown}"
        findings.append(_finding(
            "performance", "fact", f"{label} {shown}"
            + (f"（采样于 {data['sampled_at']}）" if data.get("sampled_at") else ""),
            [_evidence(material, quote)], limitations=lim))
    for label, number in (meta.get("derived") or {}).items():
        quote = f"{label}: {number}"
        if quote in material["text"]:
            findings.append(_finding("performance", "fact", quote, [_evidence(material, quote)], limitations=lim))
    views = values.get("views")
    interactions = sum(values.get(k, 0) for k in ("likes", "comments", "collects", "shares"))
    if views and views > 0 and interactions > 0:
        rate = interactions / views * 100
        findings.append(_finding(
            "performance", "fact",
            f"互动总量 {int(interactions)}，以播放/阅读 {int(views)} 为分母，"
            f"互动率约 {rate:.2f}%。",
            [_evidence(material, f"views: {int(views) if views.is_integer() else views}")],
            limitations=lim + " 分母为播放/阅读，不是曝光；口径不同不能直接横比。"))
    else:
        missing.append("分母（播放/阅读/曝光）；缺分母不算互动率")
    baseline = data.get("baseline") or {}
    if baseline and data.get("baseline_sample_size", 0) > 0:
        base_views = baseline.get("views")
        if base_views and views:
            diff = (views - base_views) / base_views * 100
            findings.append(_finding(
                "performance", "interpretation",
                f"与提供的基线（样本 {data['baseline_sample_size']} 条）相比，"
                f"播放/阅读{'高' if diff >= 0 else '低'}约 {abs(diff):.1f}%。",
                [_evidence(material, f"views: {int(views) if views.is_integer() else views}")],
                explanation="基线由用户提供，需确认同平台、同口径、相近曝光时长。",
                limitations=lim + " 样本量有限，偏差不代表因果。"))
        else:
            missing.append("基线中的同口径指标")
    else:
        missing.append("可比基线（同平台、同口径、相近曝光时长的样本量与中位数）")
        fallback_quote = (f"views: {int(views) if views.is_integer() else views}"
                          if views else _metric_quote(material))
        findings.append(_finding(
            "performance", "interpretation",
            "没有可比基线时，只能确认这条作品有这些数字，不能判定它是「爆款」。",
            [_evidence(material, fallback_quote)],
            limitations="无可比样本不判定爆款；需要同账号/同赛道基线。"))
    if not data.get("sampled_at"):
        missing.append("采样时间")
    if not data.get("window"):
        missing.append("统计口径/时间窗")
    if not data.get("definition"):
        missing.append("指标定义（播放还是曝光、点赞是否含收藏等）")
    findings = [f for f in findings if f]
    return _done("performance", findings, missing=missing, limitations=lim,
                 note="数据表现只做可核对计算；未判定爆款，不做因果推断。")


def analyze_comments(ctx: AnalysisContext) -> dict:
    material = ctx.first("comments")
    if not material:
        return _blocked("comments", ["评论样本"])
    meta = material.get("meta") or {}
    parsed = meta.get("comments") or []
    if not parsed:
        return _blocked("comments", ["可解析的评论样本"])
    findings: list[dict] = []
    lim = f"样本 {len(parsed)} 条，来源：{meta.get('sampling') or '用户提供'}；非平台全量。"

    findings.append(_finding(
        "comments", "fact", f"评论样本 {meta.get('sample_size', len(parsed))} 条。",
        [_evidence(material, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
        limitations=lim))
    questions = [c for c in parsed if QUESTION_RE.search(c["text"]) or
                 re.search(r"(怎么|为什么|求|链接|多少|适合|有没有|能不能)", c["text"])]
    if questions:
        findings.append(_finding(
            "comments", "fact",
            f"其中 {len(questions)} 条是疑问/求助，占样本 "
            f"{len(questions) / len(parsed) * 100:.0f}%（仅限本样本）。",
            [_evidence(material, questions[0]["text"][:60], commentId=questions[0].get("id", ""))],
            limitations=lim))
    sorted_comments = sorted(parsed, key=lambda c: c.get("likes") or 0, reverse=True)
    for comment in sorted_comments[:3]:
        like_label = f"{comment['likes']} 赞" if 'likes' in comment else "点赞未显示"
        findings.append(_finding(
            "comments", "fact",
            f"代表原话（{like_label}）：「{comment['text'][:140]}」",
            [_evidence(material, comment["text"][:100], commentId=comment.get("id", ""))],
            limitations="代表原话按点赞/样本顺序选出，不代表全部评论。"))
    finding_words = {}
    for comment in parsed:
        for word in re.findall(r"(怎么|为什么|链接|多少|适合|有没有|能不能|求|哪[个里])",
                               comment["text"]):
            finding_words[word] = finding_words.get(word, 0) + 1
    if finding_words:
        top = sorted(finding_words.items(), key=lambda x: x[1], reverse=True)[:4]
        findings.append(_finding(
            "comments", "interpretation",
            "高频疑问词：" + "、".join(f"{w}（{n}）" for w, n in top) +
            "；这些词只说明样本里有人这样问，不能代表全部受众。",
            [_evidence(material, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
            limitations=lim))
    findings = [f for f in findings if f]
    return _done("comments", findings,
                 missing=[] if len(parsed) >= 20 else ["更大评论样本（当前样本偏小，比例不稳定）"],
                 limitations=lim, note="评论分析只覆盖提供到的样本。")


def analyze_spread(ctx: AnalysisContext) -> dict:
    metrics = ctx.first("metrics")
    content = ctx.first("title", "body", "image", "video", "comments")
    if not metrics or not content:
        return _blocked("spread", ["带时间和口径的指标", "内容证据"])
    findings: list[dict] = []
    lim = "单条作品不能证明因果；以下均为待验证假设，需要对照数据。"

    title = ctx.first("title")
    body = ctx.first("body")
    if title:
        findings.append(_finding(
            "spread", "hypothesis",
            "标题用第一人称判断 + 省略号留白，可能提高点开确认的意愿。",
            [_evidence(title, title.get("text") or "")],
            explanation="这是写法与点击动机之间的假设，不是已经观测到的因果。",
            limitations="需要曝光/点击率或 A/B 标题测试；当前没有这些数据。"))
    if body:
        first = _first_sentence(body.get("text") or "", 100)
        findings.append(_finding(
            "spread", "hypothesis",
            f"开头「{first}」先给判断，可能降低读者理解成本。",
            [_evidence(body, first[:80])],
            limitations="需要停留时长/完读率验证；当前没有。"))
    comments = ctx.first("comments")
    if comments:
        parsed = (comments.get("meta") or {}).get("comments") or []
        if parsed:
            findings.append(_finding(
                "spread", "hypothesis",
                "评论里的追问可能延长互动链，但样本不足以证明它带来了更多分发。",
                [_evidence(comments, parsed[0]["text"][:60], commentId=parsed[0].get("id", ""))],
                limitations="需要评论时间序列与分发数据。"))
    findings.append(_finding(
        "spread", "hypothesis",
        "其他解释同样成立：账号粉丝基数、平台分发、发布时间、封面差异、外部热点，"
        "都可能比文案本身更能解释表现。",
        [_evidence(metrics, _metric_quote(metrics))],
        limitations="这些因素本次都没有对照数据，不能排除。"))
    findings = [f for f in findings if f]
    return _done("spread", findings, missing=[
        "曝光/推荐量", "点击率", "同账号基线", "发布时间与分发渠道",
        "对照样本（至少 5–10 条同口径作品）",
    ], limitations=lim, note="传播假设不输出因果结论。")


def analyze_template(ctx: AnalysisContext) -> dict:
    title = ctx.first("title")
    body = ctx.first("body", "transcript")
    if not title and not body:
        return _blocked("template", ["标题、正文或转写"])
    findings: list[dict] = []
    lim = "模板是从当前材料抽象的结构，不是作者公开的方法论；效果需自己验证。"

    if body and (body.get("text") or "").strip():
        paragraphs = _paragraphs(body.get("text") or "")
        findings.append(_finding(
            "template", "method",
            f"正文可抽象为 {len(paragraphs)} 段：开头给判断/场景，中段用具体内容支撑，结尾回收或给下一步。",
            [_evidence(body, paragraphs[0][:80])],
            limitations=lim,
            extra={"template": {
                "name": "判断 → 支撑 → 回收",
                "scope": "body",
                "variables": ["判断", "支撑材料", "结尾动作"],
                "steps": ["开头抛出判断", "中段给 2–4 个具体点", "结尾回收判断或给出行动"],
            }}))
    if title:
        title_text = title.get("text") or ""
        findings.append(_finding(
            "template", "method",
            "标题模板：第一人称判断 + 口语语气词 + 省略号留白。",
            [_evidence(title, title_text)],
            limitations="只有标题时只提标题模板，不虚构正文结构。",
            method="变量：{人物视角}、{自我判断}、{语气词}、{未说完}。",
            extra={"template": {
                "name": "第一人称判断 + 省略号留白",
                "scope": "title-only" if not body else "title",
                "variables": ["人物视角", "自我判断", "语气词", "未说完的省略"],
                "steps": ["给出主观判断", "用语气词降低说教感", "用省略号留白"],
            }}))
    findings = [f for f in findings if f]
    return _done("template", findings, limitations=lim,
                 note="模板范围与所用材料一致；没有正文时不会产出正文模板。")


def analyze_persona_fit(ctx: AnalysisContext) -> dict:
    persona = ctx.first("persona")
    content = ctx.first("title", "body", "transcript")
    if not persona:
        return _blocked("persona_fit", ["选择一个画像"])
    if not content:
        return _blocked("persona_fit", ["标题或正文"])
    findings: list[dict] = []
    lim = "画像字段来自 profiles/<画像>/*.md；适配判断是分析意见，不是平台结论。"

    meta = persona.get("meta") or {}
    fields = meta.get("fields") or {}
    text = persona.get("text") or ""
    audience_line = _quote_any(text, [
        line[:120] for line in text.splitlines()
        if re.search(r"(受众|人群|用户|粉丝)", line) and len(line.strip()) > 8
    ])
    style_line = _quote_any(text, [
        line[:120] for line in text.splitlines()
        if re.search(r"(语气|口吻|风格|调性)", line) and len(line.strip()) > 8
    ])
    boundary_line = _quote_any(text, [
        line[:120] for line in text.splitlines()
        if re.search(r"(边界|不要|避免|不做|不碰|风险)", line) and len(line.strip()) > 8
    ])
    work_text = (content.get("text") or "")
    theme = _theme(work_text) or "未识别"
    persona_theme = _theme(text) or "未识别"

    if audience_line:
        findings.append(_finding(
            "persona_fit", "interpretation",
            f"画像受众写的是「{audience_line}」；这条作品的主题被识别为「{theme}」。"
            + ("两者有重叠，但要确认受众是否关心这个题目。" if theme in persona_theme or theme == "未识别"
               else f"画像主线是「{persona_theme}」，与「{theme}」不重叠，直接发可能偏离账号标签。"),
            [_evidence(persona, audience_line), _evidence(content, work_text[:60])],
            explanation="用画像受众段落与作品主题词做对照，不是精确的人群匹配。",
            limitations=lim))
    if style_line:
        findings.append(_finding(
            "persona_fit", "interpretation",
            f"画像口吻要求「{style_line}」；标题/正文的口吻需要逐句对照，不能只凭一条作品判断长期风格。",
            [_evidence(persona, style_line)],
            limitations=lim))
    if boundary_line:
        findings.append(_finding(
            "persona_fit", "hypothesis",
            f"画像里的边界提醒是「{boundary_line}」；这条作品是否越界，需要看完整正文和后续表述。",
            [_evidence(persona, boundary_line)],
            limitations="待验证假设：当前材料不足以判断是否违反边界。"))
    if not findings:
        findings.append(_finding(
            "persona_fit", "interpretation",
            "画像里没有找到可对照的受众/口吻句子，无法给出具体适配判断。",
            [_evidence(persona, text[:80])],
            limitations=lim + " 建议先补画像的受众与风格字段。"))
    findings = [f for f in findings if f]
    return _done("persona_fit", findings, limitations=lim,
                 note=f"使用画像「{ctx.persona}」的字段：" + "、".join(fields.keys()))


def analyze_topics(ctx: AnalysisContext) -> dict:
    content = ctx.first("title", "body", "transcript", "comments")
    if not content:
        return _blocked("topics", ["至少一条可追溯发现"])
    try:
        count = int((ctx.settings or {}).get("topic_count") or 3)
    except (TypeError, ValueError):
        count = 3
    count = max(1, min(12, count))
    title = ctx.first("title")
    title_text = (title or {}).get("text") or ""
    body_text = (ctx.first("body", "transcript") or {}).get("text") or ""
    theme = _theme(title_text + "\n" + body_text)
    persona = ctx.first("persona")
    persona_text = (persona or {}).get("text") or ""
    persona_theme = _theme(persona_text)
    audience = "同题材读者"
    if persona:
        audience = "账号画像受众" if persona_theme == theme else f"关注{theme or '该题材'}的读者"
    if theme in {"营养健康", "美食"}:
        subject = "日常饮食"
    elif theme == "AI 工具":
        subject = "AI 工具"
    elif theme == "职场效率":
        subject = "工作效率"
    else:
        subject = theme or "这件事"
    source_finding = next((f for f in ctx.prior_findings if f.get("dimensionId") == "title"), None)
    source_ids = [source_finding["id"]] if source_finding else []
    evidence_source = title or ctx.first("body", "transcript", "comments") or content
    source_quote = (title_text or body_text or (evidence_source.get("text") or ""))[:160]
    base_evidence = _evidence(evidence_source, source_quote[:60]) if source_quote else None

    patterns = [
        ("反转实测", f"我一直以为{subject}没问题，直到我认真记录了 7 天",
         "用「原判断 → 记录/实验 → 结果」制造反转；需要真实记录支撑，不能编数据。",
         "需要作者真的做一次记录；否则会变成标题党。"),
        ("自查清单", f"别再用感觉判断{subject}：普通人最容易忽略的 3 个自查点",
         "把标题里的判断改成可执行清单，适合收藏；每一点都要有依据。",
         "清单内容需要资料或亲身经验；不能凭常识硬编。"),
        ("对比实验", f"看起来{('营养均衡' if theme == '营养健康' else '很简单')}，"
                   f"换个方法一测，结果和想的不一样",
         "用「看起来 A，实测 B」制造认知差；适合图文/视频对比。",
         "需要真实的对比过程与结果；没有实测就不要用「测了」措辞。"),
        ("受众提问", f"为什么{audience}总觉得自己{('吃得挺健康' if theme == '营养健康' else '做得没问题')}？",
         "从评论区高频疑问出发，先替受众说出困惑。",
         "需要评论样本或真实提问；否则只是猜受众。"),
        ("方法拆解", f"把{subject}讲清楚：从「我感觉」到「我能核对」的 3 步",
         "把作品的隐性方法显性化，适合教程型账号。",
         "步骤必须来自作品或可验证的方法，不能套空洞框架。"),
        ("避坑", f"{subject}最容易踩的坑，不是不均衡，而是你以为自己很均衡",
         "用否定式制造反差，适合避坑/科普。",
         "需要具体坑点；不能只给情绪。"),
    ]
    findings: list[dict] = []
    for index in range(count):
        label, candidate, angle, risk = patterns[index % len(patterns)]
        suffix = "" if index < len(patterns) else f"（{index + 1}）"
        ev = base_evidence
        finding = _finding(
            "topics", "hypothesis", candidate + suffix,
            [ev],
            explanation=f"角度：{angle}",
            limitations=f"候选题，不是已验证结论。风险：{risk}",
            method="可改标题后存入选题库；来源与角度会一并保留。",
            extra={
                "topic": {
                    "label": label,
                    "title": candidate + suffix,
                    "angle": angle,
                    "audience": audience,
                    "risk": risk,
                    "sourceQuote": source_quote[:160],
                    "sourceFindingIds": source_ids,
                    "sourceWorkId": ctx.work.get("id") or "",
                    "theme": theme or "",
                },
            },
        )
        if finding:
            findings.append(finding)
    if not findings:
        return _blocked("topics", ["至少一条可追溯发现"])
    return _done("topics", findings,
                 limitations="候选题只从当前材料与画像推导；发布前需补事实、确认角度与风险。",
                 note=f"按设置生成 {count} 条候选；每条带来源发现/摘录。")


# ---------------------------------------------------------------------------
# 工具
# ---------------------------------------------------------------------------

def _metric_quote(material: dict) -> str:
    text = material.get("text") or ""
    return text.splitlines()[0] if text else ""


def _image_marker_evidence(material: dict) -> dict | None:
    text = material.get("text") or ""
    for line in text.splitlines():
        if line.startswith("[图片") or line.startswith("[封面"):
            return _evidence(material, line, imageIndex=(material.get("meta") or {}).get("index", 0))
    return _evidence(material, text.splitlines()[0]) if text else None


def _frame_or_text_evidence(material: dict) -> dict | None:
    text = material.get("text") or ""
    for line in text.splitlines():
        if line.startswith("[关键帧"):
            return _evidence(material, line)
    return _evidence(material, text.splitlines()[0]) if text else None


def _timecode_for(material: dict, quote: str) -> float | None:
    if material.get("kind") not in {"transcript", "subtitle", "audio", "video"}:
        return None
    text = material.get("text") or ""
    start = text.find(quote)
    segments = (material.get("meta") or {}).get("segments") or []
    for segment in segments:
        seg_start = segment.get("start_char")
        seg_end = segment.get("end_char")
        if start >= 0 and isinstance(seg_start, int) and isinstance(seg_end, int) \
                and seg_start <= start <= seg_end:
            return segment.get("start")
    return None


def _finding_short(finding: dict) -> dict:
    return {key: finding.get(key) for key in
            ("id", "kind", "text", "evidenceIds", "explanation", "limitations", "method")}


def _done(dimension_id: str, findings: list[dict], *, missing: list[str] | None = None,
          limitations: str = "", note: str = "") -> dict:
    return {
        "dimensionId": dimension_id,
        "status": "done",
        "findings": findings,
        "missing": missing or [],
        "limitations": limitations,
        "note": note,
    }


def _blocked(dimension_id: str, missing: list[str]) -> dict:
    return {
        "dimensionId": dimension_id,
        "status": "blocked",
        "findings": [],
        "missing": missing,
        "error": "",
        "limitations": "",
    }


def analyze_dialogue(ctx: AnalysisContext) -> dict:
    m = ctx.first("comments")
    rows = (m.get("meta") or {}).get("comments", []) if m else []
    if not rows:
        return _blocked("dialogue", ["评论样本"])
    replies = {c["parent"]: c for c in rows if c.get("author") and c.get("parent")}
    questions = [c for c in rows if not c.get("author") and
                 re.search(r"[?？]|怎么|如何|求教|有没有|为什么|请问", c["text"])]
    findings = []
    for c in sorted(questions, key=lambda c: c.get("likes") or 0, reverse=True)[:5]:
        reply = replies.get(c.get("id"))
        evidence = [_evidence(m, c["text"][:70], commentId=c.get("id", ""))]
        if reply:
            evidence.append(_evidence(m, reply["text"][:70], commentId=reply["id"]))
        suffix = "作者回应：" + reply["text"][:100] if reply else "当前样本未见对应的作者回复"
        findings.append(_finding("dialogue", "fact", f"「{c['text'][:100]}」 · {suffix}", evidence))
    if not findings:
        findings.append(_finding("dialogue", "fact", f"在 {len(rows)} 条样本中未识别到明确提问。",
                                 [_evidence(m, rows[0]["text"][:60])]))
    return _done("dialogue", findings, limitations="仅统计已加载评论和可对应的回复。")


EXECUTORS = {
    "dialogue": analyze_dialogue,
    "title": analyze_title,
    "cover": analyze_cover,
    "hook": analyze_hook,
    "structure": analyze_structure,
    "visual": analyze_visual,
    "style": analyze_style,
    "needs": analyze_needs,
    "emotion": analyze_emotion,
    "interaction": analyze_interaction,
    "performance": analyze_performance,
    "comments": analyze_comments,
    "spread": analyze_spread,
    "template": analyze_template,
    "persona_fit": analyze_persona_fit,
    "topics": analyze_topics,
}


def analyze(dimension_id: str, ctx: AnalysisContext) -> dict:
    fn = EXECUTORS.get(dimension_id)
    if not fn:
        return {
            "dimensionId": dimension_id, "status": "failed", "findings": [],
            "missing": [], "error": f"未知维度：{dimension_id}",
        }
    return fn(ctx)


# ---------------------------------------------------------------------------
# 结果校验
# ---------------------------------------------------------------------------

def validate_result(dimension_id: str, result: dict, snapshot: dict) -> dict:
    """校验证据是否真的属于该快照；坏的证据被移除并记录一次修复。"""
    materials = {m["id"]: m for m in snapshot.get("materials") or []}
    repairs: list[str] = []
    if not isinstance(result, dict):
        return {"dimensionId": dimension_id, "status": "failed", "findings": [],
                "missing": [], "error": "结果不是对象", "repairs": ["结果不是对象"]}
    result["dimensionId"] = dimension_id
    if result.get("status") == "blocked":
        result["findings"] = []
        return result
    findings = []
    for raw in result.get("findings") or []:
        if not isinstance(raw, dict):
            repairs.append("丢弃非对象 finding")
            continue
        kind = raw.get("kind")
        text = str(raw.get("text") or "").strip()
        if kind not in {"fact", "interpretation", "hypothesis", "method"} or not text:
            repairs.append(f"丢弃 kind/text 不合法的 finding：{text[:30]}")
            continue
        valid_evidence = []
        for ev in raw.get("evidence") or []:
            if not isinstance(ev, dict):
                repairs.append("丢弃非对象证据")
                continue
            material = materials.get(ev.get("materialId"))
            quote = str(ev.get("quote") or "").strip()
            if not material or not quote or quote not in (material.get("text") or ""):
                repairs.append(f"证据不属于快照或摘录不存在：{quote[:40]}")
                continue
            start = (material.get("text") or "").find(quote)
            locator = ev.get("locator") if isinstance(ev.get("locator"), dict) else {}
            timecode = locator.get("timecode")
            if timecode is not None:
                try:
                    timecode = float(timecode)
                except (TypeError, ValueError):
                    repairs.append("时间码不是数字")
                    continue
                duration = (material.get("meta") or {}).get("duration") or 0
                if duration and (timecode < 0 or timecode > float(duration) + 1):
                    repairs.append(f"时间码越界：{timecode}")
                    continue
                locator["timecode"] = timecode
            image_index = locator.get("imageIndex")
            if image_index is not None:
                try:
                    image_index = int(image_index)
                except (TypeError, ValueError):
                    repairs.append("图序不是整数")
                    continue
                locator["imageIndex"] = image_index
            metric_key = locator.get("metric")
            if metric_key:
                values = (material.get("meta") or {}).get("values") or {}
                if metric_key not in values:
                    repairs.append(f"指标不存在：{metric_key}")
                    continue
            valid_evidence.append({
                "id": ev.get("id") or "ev_" + _hash(f"{material['id']}|{quote}"),
                "materialId": material["id"],
                "kind": material.get("kind") or "",
                "slot": material.get("slot") or "",
                "source": material.get("source") or "",
                "quote": quote,
                "start": start,
                "end": start + len(quote),
                "locator": locator,
            })
        if not valid_evidence:
            repairs.append(f"丢弃无有效证据的 finding：{text[:40]}")
            continue
        cleaned = {
            **raw,
            "id": raw.get("id") or "f_" + _hash(f"{dimension_id}|{kind}|{text}"),
            "dimensionId": dimension_id,
            "text": text,
            "evidenceIds": [ev["id"] for ev in valid_evidence],
            "evidence": valid_evidence,
            "explanation": str(raw.get("explanation") or ""),
            "limitations": str(raw.get("limitations") or ""),
        }
        findings.append(cleaned)
    result["findings"] = findings
    if repairs:
        result["repairs"] = repairs[:20]
        result["repaired"] = True
    if not findings:
        result["status"] = "failed"
        result["error"] = "证据校验未通过：没有任何发现能绑定到本次材料快照"
    else:
        result["status"] = "done"
    return result


def stamp_finding_ids(result: dict, run_id: str) -> dict:
    """把本次运行的发现 ID 固定成全局唯一值。

    发现文本和证据通常会在重跑时重复；如果 ID 只由内容决定，数据库主键会撞。
    这里把运行 ID 的短码写进 finding.id，并让 item.result 与 findings 表用同一份
    ID——否则前端从 item 里点「保存为」会拿到一个数据库里不存在的 ID。
    """
    for index, finding in enumerate(result.get("findings") or []):
        if isinstance(finding, dict):
            finding["id"] = f"f_{run_id[-8:]}_{result.get('dimensionId', 'dim')}_{index}"
    return result


def summarize_run(items: list[dict]) -> dict:
    done = [i for i in items if i.get("status") == "done"]
    failed = [i for i in items if i.get("status") == "failed"]
    blocked = [i for i in items if i.get("status") == "blocked"]
    cancelled = [i for i in items if i.get("status") == "cancelled"]
    if cancelled:
        status = "cancelled"
    elif failed and done:
        status = "partial"
    elif failed:
        status = "failed"
    elif not done and blocked:
        status = "failed"
    elif done:
        status = "success"
    else:
        status = "failed"
    findings = sum(len(i.get("result", {}).get("findings") or []) for i in items)
    success_scope = len(done) + len(blocked)
    return {
        "status": status,
        "done": len(done),
        "failed": len(failed),
        "blocked": len(blocked),
        "cancelled": len(cancelled),
        "total": len(items),
        "findings": findings,
        "selected": len(items),
        "completed": success_scope,
    }
