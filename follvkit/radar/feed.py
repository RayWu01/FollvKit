"""把采集到的热榜组装成「值得我做」的实验版视图。

判断标准（可解释、零模型调用）：

    值得度 = 相关性 × 上升 × 可做性 × 风险系数

- 相关性：标题命中画像所选的垂类词（命中越多越相关）
- 上升：用历史采样算出的名次变化；新出现的条目直接算强上升
- 可做性：垂类文章有原文可引用 > 热榜条目有链接 > 只有标题
- 风险：灾难/伤亡/案件类降权或隐藏，时政/未证实标注提醒
"""
from __future__ import annotations

import time
from datetime import datetime

from . import history as history_module
from .categories import Category, Match, classify, risk_of

MAX_ITEMS_PER_VIEW = 60
# 跨平台合并用的标题规范化：去掉话题符号、标点、空白，再比。
_TITLE_NOISE = "＃#【】[]（）()《》<>·:：,，。.！!？?、\"'“”‘’|/-—~ "


def merge_key(title: str) -> str:
    return "".join(ch for ch in title if ch not in _TITLE_NOISE).lower()


# 平台措辞差异：同一件事在知乎叫「如何评价 X」，在微博叫「X 冲上热搜」。
_PREFIX_NOISE = ("如何评价", "如何看待", "怎么看", "为什么", "网友称", "媒体称", "消息称", "官方回应")
_SUFFIX_NOISE = ("冲上热搜", "引发热议", "引热议", "官方回应", "发布", "官宣", "曝光", "回应", "刷屏")


def _strip_filler(text: str) -> str:
    """去掉「如何评价」「发布」这类不承载事件信息的壳，再比相似度。"""
    changed = True
    while changed:
        changed = False
        for prefix in _PREFIX_NOISE:
            if text.startswith(prefix) and len(text) > len(prefix) + 5:
                text, changed = text[len(prefix):], True
        for suffix in _SUFFIX_NOISE:
            if text.endswith(suffix) and len(text) > len(suffix) + 5:
                text, changed = text[:-len(suffix)], True
    return text


def same_event(left: str, right: str) -> bool:
    """同一件事的标题在平台上往往不一样长（「X 发布」/「如何评价 X」）。

    短标题被长标题包含就算同一件；要求至少 6 个字，避免「发布会」这种短词乱合并。
    """
    left, right = _strip_filler(left), _strip_filler(right)
    if left == right:
        return True
    shorter, longer = (left, right) if len(left) <= len(right) else (right, left)
    return len(shorter) >= 6 and shorter in longer
MAX_GLOBAL_PER_PLATFORM = 20
# 上升窗口：6 小时内的名次变化最能说明「还来不来得及做」。
RISING_WINDOW_SECONDS = 6 * 3600


def _published_ts(value: object) -> float | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, OverflowError):
        return None


def _rising(trace: dict | None, now: float) -> tuple[float, str, dict]:
    """返回 (0-1 的上升分, 人话标签, 供前端用的明细)。"""
    if not trace:
        # 没有历史不等于不火，只是我们还不知道——给中性分，界面标「数据不足」。
        return 0.5, "刚进榜", {"known": False}
    first_rank = trace["first_rank"]
    last_rank = trace["last_rank"]
    delta = first_rank - last_rank           # 正数 = 名次前移（更热）
    age = max(0.0, now - trace["first_seen"])
    detail = {"known": True, "from": first_rank, "to": last_rank, "delta": delta,
              "age_seconds": int(age), "samples": trace["samples"]}
    if trace["samples"] <= 1:
        return 0.55, "首次出现", detail
    if delta >= 10:
        return 0.95, f"↑{first_rank}→{last_rank}", detail
    if delta >= 5:
        return 0.82, f"↑{first_rank}→{last_rank}", detail
    if delta >= 1:
        return 0.66, f"↑{first_rank}→{last_rank}", detail
    if delta == 0:
        return 0.45, "名次持平", detail
    return 0.24, f"↓{first_rank}→{last_rank}", detail


# 分档而不是精确名次：32 分和 33 分之间没有真实差异，硬排名次等于制造假精确。
TIERS = (
    ("a", "值得做", 45),
    ("b", "可以看看", 30),
    ("c", "备选", 0),
)


def tier_of(score: int) -> dict:
    for key, label, floor in TIERS:
        if score >= floor:
            return {"key": key, "label": label, "floor": floor}
    return {"key": "c", "label": "备选", "floor": 0}


def _heat_factor(rank: int) -> float:
    """还没有历史采样时的替代信号：同一平台里越靠前越热。

    没有它，首屏所有条目都会因为「上升未知」拿到同一个 0.5，分数全是 29-35，
    排序等于没有排序。有了它，榜首和垫底至少能拉开。
    """
    if rank <= 3:
        return 0.9
    if rank <= 10:
        return 0.75
    if rank <= 30:
        return 0.6
    return 0.5


def _relevance(matches: list[Match], custom_hits: list[str], selected: set[str]) -> tuple[float, list[dict]]:
    """相关性只算「用户选中的垂类」；没选垂类时按全选处理。"""
    relevant = [match for match in matches if not selected or match.category.id in selected]
    weight = max((match.weight for match in relevant), default=0.0)
    if custom_hits:
        weight = min(1.0, max(weight, 0.7) + 0.1 * min(len(custom_hits), 2))
    labels = [{"id": match.category.id, "label": match.category.label, "hits": match.hits[:4]}
              for match in relevant]
    return weight, labels


def build(*, hot_groups: list[dict], vertical_groups: list[dict], prefs: dict,
          categories: tuple[Category, ...], history_path, persona: str = "",
          vertical_categories: dict[str, list[str]] | None = None,
          now: float | None = None) -> dict:
    now = time.time() if now is None else now
    selected = set(prefs.get("categories") or [])
    extra = [term for term in prefs.get("extra_keywords") or [] if term]
    excluded = [term for term in prefs.get("exclude_keywords") or [] if term]
    hide_risky = prefs.get("risk") == "hide"
    by_id = {category.id: category for category in categories}
    implied = vertical_categories or {}

    history_module.record(history_path, [*hot_groups, *vertical_groups], now)
    traces = history_module.traces(history_path, RISING_WINDOW_SECONDS, now)

    def annotate(group: dict, kind: str, rank: int, item: dict) -> dict | None:
        title = item.get("title") or ""
        if any(term in title for term in excluded):
            return None
        matches = classify(title, categories)
        # 垂类源自带的归属：IT之家出的就是科技，量子位出的就是 AI，
        # 不能因为标题里没写「AI」两个字就把它们筛掉。
        if kind == "vertical":
            seen = {match.category.id for match in matches}
            for category_id in implied.get(str(group.get("platform")), []):
                category = by_id.get(category_id)
                if category is not None and category.id not in seen:
                    matches.append(Match(category, []))
                    seen.add(category.id)
        custom_hits = [term for term in extra if term in title]
        relevance, labels = _relevance(matches, custom_hits, selected)
        risk = risk_of(title)
        if hide_risky and risk.level == "high":
            return None
        rising, rising_label, rising_detail = _rising(
            traces.get(f"{group.get('platform')}:{item.get('id')}"), now)
        url = item.get("url") or ""
        doable = 0.9 if kind == "vertical" else (0.75 if url else 0.6)
        factor = {"high": 0.2, "medium": 0.6}.get(risk.level, 1.0)
        # 上升还不可知（没历史或只有一笔采样）时退回「榜内名次」，并如实注明。
        estimated = not rising_detail.get("known") or rising_detail.get("samples", 0) <= 1
        momentum = _heat_factor(rank) if estimated else rising
        score = round(100 * relevance * momentum * doable * factor)
        parts = []
        if labels and labels[0]["hits"]:
            hit = labels[0]
            parts.append(f"命中「{hit['label']}」{len(hit['hits'])} 个词")
        elif labels:
            parts.append(f"来自「{labels[0]['label']}」垂类源")
        elif custom_hits:
            parts.append(f"命中你加的词「{custom_hits[0]}」")
        if not estimated:
            parts.append(f"{RISING_WINDOW_SECONDS // 3600} 小时内 {rising_label}")
        elif not rising_detail.get("known"):
            parts.append(f"还没有历史采样，先按榜内第 {rank} 名估")
        else:
            parts.append(f"采样还少，先按榜内第 {rank} 名估")
        if kind == "vertical":
            parts.append("有原文可引用")
        if risk.level != "none":
            parts.append(risk.reason)
        return {
            "id": item.get("id") or "",
            "title": title,
            "url": url,
            "platform": group.get("platform") or "",
            "platform_label": group.get("label") or "",
            "kind": kind,
            "rank": rank,
            "hot": item.get("hot") or "",
            "published_at": item.get("published_at"),
            "categories": labels,
            "custom_hits": custom_hits[:3],
            "relevance": round(relevance, 3),
            "score": score,
            "tier": tier_of(score),
            "rising": "刚进榜" if estimated and not rising_detail.get("known") else rising_label,
            "estimated": estimated,
            "rising_detail": rising_detail,
            "risk": {"level": risk.level, "label": risk.label, "reason": risk.reason}
            if risk.level != "none" else None,
            "also_on": [],
            "why": " · ".join(parts) or "刚进榜，还没有足够信息",
        }

    opportunities: list[dict] = []
    vertical: list[dict] = []
    global_views: list[dict] = []
    warnings: list[str] = []

    for group in hot_groups:
        error = group.get("error")
        items = group.get("items") or []
        if error:
            warnings.append(f"{group.get('label') or group.get('platform')}：{error.get('message', '采集失败')}")
            # 有旧数据就照常用：一次没抢到采集槽，不该让整列从页面上消失。
            if not items:
                continue
        rows = []
        for index, item in enumerate(items, start=1):
            if not isinstance(item, dict):
                continue
            row = annotate(group, "hot", index, item)
            if row is None:
                continue
            rows.append(row)
            if row["categories"] or row["custom_hits"]:
                opportunities.append(row)
        if rows:
            global_views.append({
                "platform": group.get("platform") or "",
                "label": group.get("label") or "",
                "fetched_at": group.get("fetched_at"),
                "items": rows[:MAX_GLOBAL_PER_PLATFORM],
            })

    for group in vertical_groups:
        error = group.get("error")
        items = group.get("items") or []
        if error:
            warnings.append(f"{group.get('label') or group.get('platform')}：{error.get('message', '采集失败')}")
            if not items:
                continue
        for index, item in enumerate(items, start=1):
            if not isinstance(item, dict):
                continue
            row = annotate(group, "vertical", index, item)
            if row is None:
                continue
            if selected and not row["categories"] and not row["custom_hits"]:
                continue
            vertical.append(row)

    # 「我的机会」：得有人在涨，或者有明确的垂类归属——只是「在榜」不算机会。
    def is_opportunity(row: dict) -> bool:
        if row["risk"] and row["risk"]["level"] == "high":
            return False
        rising = row["rising_detail"].get("delta", 0)
        known = row["rising_detail"].get("known")
        fresh = row["rising_detail"].get("age_seconds", 0) < 3 * 3600
        if row["categories"] or row["custom_hits"]:
            return True
        if not selected:
            # 还没选垂类：至少把各平台排在前面的给出来，而不是给一张空列表。
            return row["rank"] <= 8 or (known and (rising >= 2 or fresh))
        return known and (rising >= 2 or fresh)

    opportunities = [row for row in opportunities if is_opportunity(row)]

    # 跨平台合并：同一件事在微博和抖音同时上榜时，只占一条，标注「另有 N 个平台」。
    merged: list[dict] = []
    for row in opportunities:
        key = merge_key(row["title"])
        kept = next((item for item in merged
                     if same_event(merge_key(item["title"]), key)), None)
        if kept is None:
            merged.append(row)
            continue
        kept["also_on"].append({"platform": row["platform"], "label": row["platform_label"],
                                "rank": row["rank"]})
        if row["score"] > kept["score"]:
            row["also_on"] = kept["also_on"] + row["also_on"]
            merged[merged.index(kept)] = row
            kept = row
        elif row["id"] and not kept.get("url"):
            kept["url"] = row["url"]
    opportunities = merged
    for row in opportunities:
        if row["also_on"]:
            others = "、".join(dict.fromkeys(entry["label"] for entry in row["also_on"]))
            row["why"] = f"{row['why']} · 另在{others}上榜"
    # 同档内按相关性、平台名次稳定排列；跨平台都上榜的优先（说明是真事不是单平台热搜）。
    opportunities.sort(key=lambda row: (row["tier"]["key"], -row["relevance"],
                                        -len(row["also_on"]), row["rank"], row["title"]))
    vertical.sort(key=lambda row: (_published_ts(row["published_at"]) or 0, row["score"]), reverse=True)

    # 计数要和真正返回的列表一致：页签上写 70、列表里只有 60 会让人以为丢了数据。
    shown_opportunities = opportunities[:MAX_ITEMS_PER_VIEW]
    shown_vertical = vertical[:MAX_ITEMS_PER_VIEW]
    return {
        "version": 1,
        "persona": persona,
        "selected_categories": sorted(selected),
        "history": {"window_hours": RISING_WINDOW_SECONDS // 3600,
                    "tracked": len(traces),
                    "ready": len(traces) > 0},
        "counts": {"opportunities": len(shown_opportunities), "vertical": len(shown_vertical),
                   "platforms": len(global_views)},
        "opportunities": shown_opportunities,
        "vertical": shown_vertical,
        "global": global_views,
        "warnings": warnings[:8],
        "sampled_at": int(now),
    }
