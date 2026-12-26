"""实验版热点雷达：归类、上升、偏好、跨平台合并与接口隔离。

这些测试不碰子进程/网络：采集层用假的 group 直接喂，专测「判断逻辑」本身。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "web")]

from follvkit.radar import categories as radar_categories
from follvkit.radar import feed as radar_feed
from follvkit.radar import history as radar_history
from follvkit.radar import prefs as radar_prefs


def group(platform, label, titles, *, error=None):
    items = [{"id": f"{platform}-{index}", "title": title, "url": f"https://example.com/{platform}/{index}",
              "hot": "100", "heat": {"value": 100, "text": "100", "unit": ""}}
             for index, title in enumerate(titles, start=1)]
    return {"platform": platform, "label": label, "items": items, "error": error,
            "fetched_at": "2026-12-09T00:00:00+00:00"}


def prefs(**overrides):
    base = radar_prefs.default_prefs()
    base.update(overrides)
    return base


# ---- 归类 ---------------------------------------------------------------

def test_classify_matches_chinese_and_keeps_ascii_word_boundaries():
    category_ids = lambda title: [match.category.id for match in radar_categories.classify(title)]

    assert "ai" in category_ids("OpenAI 发布新模型，普通人也能用")
    assert "auto" in category_ids("小米汽车11月上险量公布")
    assert category_ids("一封 MAIL 引发的误会") == [], "AI 不该命中 MAIL 里的字母"
    assert "ai" in category_ids("AIGC 工具盘点"), "AI 应当命中 AIGC 这种紧邻的写法"


def test_classify_respects_exclude_terms_and_multi_label():
    assert "ai" not in [m.category.id for m in radar_categories.classify("AI 概念股股价大涨")]
    # 一条标题可以同时属于多个垂类（手机 × 数码、汽车 × 汽车）
    labels = [m.category.id for m in radar_categories.classify("小米发布会：手机和汽车一起发")]
    assert {"gadget", "auto"} <= set(labels)


def test_custom_categories_are_merged_and_validated(tmp_path):
    path = tmp_path / "radar-categories.json"
    path.write_text(json.dumps({"categories": [
        {"id": "drama", "label": "短剧", "keywords": ["短剧", "霸总", "女频"]},
        {"id": "Bad ID", "label": "非法", "keywords": ["x"]},
        {"id": "ai", "label": "重复", "keywords": ["x"]},
        {"id": "empty", "label": "空词表", "keywords": []},
    ]}, ensure_ascii=False), encoding="utf-8")
    loaded = {category.id: category for category in radar_categories.load_categories(path)}
    assert "drama" in loaded and loaded["drama"].label == "短剧"
    assert "Bad ID" not in loaded and "empty" not in loaded
    assert loaded["ai"].label == "AI / 大模型", "自定义不能覆盖内置类目"


def test_classify_covers_games_sports_and_health_terms():
    """词典审计补出来的缺口：具体游戏名、体育、器官类健康词。"""
    ids = lambda title: [m.category.id for m in radar_categories.classify(title)]
    assert "game" in ids("王者荣耀年限皮肤泄露")
    assert "sports" in ids("梅西打进两球")
    assert "health" in ids("看懂肾脏发出的求救信号")
    assert "life" in ids("山东阳谷供暖延误超20天")


def test_game_category_does_not_swallow_game_hardware():
    """「游戏耳机上市」是数码不是游戏，也不该因为「上市」被判成商业。"""
    labels = [m.category.id for m in radar_categories.classify("易速马追风游戏耳机上市：到手价 199 元")]
    assert "game" not in labels
    assert "gadget" in labels
    assert "business" not in labels


def test_risk_levels_mark_disasters_and_unverified_claims():
    assert radar_categories.risk_of("某地地震已致多人遇难").level == "high"
    assert radar_categories.risk_of("网传某品牌即将倒闭").level == "medium"
    assert radar_categories.risk_of("新款手机发布").level == "none"


# ---- 采样历史与上升 -----------------------------------------------------

def test_history_computes_rank_delta_within_window(tmp_path):
    path = tmp_path / "history.json"
    now = time.time()
    radar_history.record(path, [group("weibo", "微博", ["热点 A", "热点 B"])], now - 3600)
    # 一小时后 A 从第 2 名爬到第 1 名：把它的顺序调换再记一次
    radar_history.record(path, [{
        "platform": "weibo", "label": "微博",
        "items": [{"id": "weibo-2", "title": "热点 B"}, {"id": "weibo-1", "title": "热点 A"}],
    }], now)
    traces = radar_history.traces(path, 6 * 3600, now)
    trace = traces["weibo:weibo-1"]
    assert trace["first_rank"] == 1 and trace["last_rank"] == 2
    assert trace["samples"] == 2
    assert trace["first_seen"] == pytest.approx(now - 3600, abs=1)


def test_history_dedupes_bursts_and_drops_old_snapshots(tmp_path):
    path = tmp_path / "history.json"
    now = time.time()
    for offset in (0, 5, 30):                    # 同一分钟内连刷三次
        radar_history.record(path, [group("weibo", "微博", ["A"])], now + offset)
    assert len(json.loads(path.read_text())["snapshots"]) == 1

    radar_history.record(path, [group("weibo", "微博", ["A"])], now + 49 * 3600)
    snapshots = json.loads(path.read_text())["snapshots"]
    assert all(row["ts"] > now + 48 * 3600 for row in snapshots), "超过 48 小时的快照要被清掉"


def test_history_ignores_corrupt_file(tmp_path):
    path = tmp_path / "history.json"
    path.write_text("{not json", encoding="utf-8")
    assert radar_history.traces(path, 3600, time.time()) == {}
    radar_history.record(path, [group("weibo", "微博", ["A"])], time.time())
    assert path.read_text(encoding="utf-8").startswith("{")


# ---- 画像偏好 -----------------------------------------------------------

def test_prefs_default_and_normalize(tmp_path):
    (tmp_path / "画像").mkdir()
    assert radar_prefs.read(tmp_path, "画像")["categories"] == []

    saved = radar_prefs.write(tmp_path, "画像", {
        "categories": ["ai", "ai", "非法 ID"],
        "extra_keywords": [" 豆包 ", "", "豆包"],
        "platforms": ["weibo", "../etc/passwd"],
        "risk": "whatever",
    })
    assert saved["categories"] == ["ai"]
    assert saved["extra_keywords"] == ["豆包"]
    assert saved["platforms"] == ["weibo"]
    assert saved["risk"] == "mark"
    assert radar_prefs.read(tmp_path, "画像")["categories"] == ["ai"]


def test_prefs_refuses_traversal_and_missing_persona(tmp_path):
    with pytest.raises(ValueError):
        radar_prefs.write(tmp_path, "../escape", {"categories": ["ai"]})
    with pytest.raises(ValueError):
        radar_prefs.write(tmp_path, "不存在", {"categories": ["ai"]})
    assert radar_prefs.path_for(tmp_path, "..") is None


def test_prefs_suggest_reads_the_profile_text(tmp_path):
    text = "我做 AI 工具测评，面向职场人，也聊手机和电脑。"
    suggested = prefs_suggest(text)
    assert suggested[0] in ("ai", "gadget", "work")
    assert "film" not in suggested


def prefs_suggest(text):
    return radar_prefs.suggest_categories(text, radar_categories.BUILTIN)


def test_score_tiers_group_instead_of_exact_rank():
    assert radar_feed.tier_of(72)["key"] == "a"
    assert radar_feed.tier_of(45)["key"] == "a"
    assert radar_feed.tier_of(44)["key"] == "b"
    assert radar_feed.tier_of(30)["key"] == "b"
    assert radar_feed.tier_of(29)["key"] == "c"


# ---- 组装：打分 / 合并 / 过滤 -------------------------------------------

def build(tmp_path, hot, vertical=(), **overrides):
    return radar_feed.build(
        hot_groups=list(hot), vertical_groups=list(vertical),
        prefs=prefs(**overrides), categories=radar_categories.BUILTIN,
        history_path=tmp_path / "history.json", persona="测试", now=time.time())


def test_feed_filters_to_selected_categories_and_marks_risk(tmp_path):
    hot = [group("weibo", "微博", ["OpenAI 发布新模型", "某地地震已致多人遇难", "某明星恋情曝光"])]
    data = build(tmp_path, hot, categories=["ai"])
    titles = [row["title"] for row in data["opportunities"]]
    assert titles == ["OpenAI 发布新模型"], "只留命中垂类的条目，且高风险不进机会列表"
    assert data["counts"]["opportunities"] == 1


def test_feed_hides_high_risk_when_configured(tmp_path):
    hot = [group("weibo", "微博", ["AI 换脸诈骗案宣判", "OpenAI 发布新模型"])]
    data = build(tmp_path, hot, categories=["ai"], risk="hide")
    assert [row["title"] for row in data["opportunities"]] == ["OpenAI 发布新模型"]


def test_feed_merges_the_same_event_across_platforms(tmp_path):
    hot = [group("weibo", "微博", ["OpenAI 发布新模型，普通人也能用"]),
           group("douyin", "抖音", ["OpenAI 发布新模型，普通人也能用"])]
    data = build(tmp_path, hot, categories=["ai"])
    assert data["counts"]["opportunities"] == 1, "同一件事只占一条"
    row = data["opportunities"][0]
    assert len(row["also_on"]) == 1
    assert "另在" in row["why"] and "抖音" in row["why"]


def test_feed_merges_differently_worded_titles_of_one_event(tmp_path):
    """「X 发布」和「如何评价 X」是同一件事，不能各占一条。"""
    hot = [group("baidu", "百度", ["《流浪地球3》首支片段发布"]),
           group("weibo", "微博", ["流浪地球3首支片段"]),
           group("zhihu", "知乎", ["如何评价《流浪地球 3》首支片段？"])]
    data = build(tmp_path, hot, categories=["film"])
    assert data["counts"]["opportunities"] == 1
    assert len(data["opportunities"][0]["also_on"]) == 2


def test_feed_extra_and_exclude_keywords_work_on_unmatched_titles(tmp_path):
    hot = [group("weibo", "微博", ["这只柴犬会自己开门", "某明星恋情曝光"])]
    data = build(tmp_path, hot, extra_keywords=["柴犬"], exclude_keywords=["明星"])
    titles = [row["title"] for row in data["opportunities"]]
    assert titles == ["这只柴犬会自己开门"], "自加词能捞起垂类外的条目，排除词能挡掉不要的"
    assert data["opportunities"][0]["custom_hits"] == ["柴犬"]


def test_feed_scores_rising_items_higher_than_falling_ones(tmp_path):
    """同样命中垂类时，「正在往上爬」的应当排在「名次往下掉」的前面。"""
    now = time.time()
    history_path = tmp_path / "history.json"
    radar_history.record(history_path, [{
        "platform": "weibo", "label": "微博",
        "items": [{"id": "weibo-2", "title": "AI 工具 B"}, {"id": "weibo-x", "title": "占位"},
                  {"id": "weibo-1", "title": "AI 工具 A"}],
    }], now - 3600)
    hot = [group("weibo", "微博", ["AI 工具 A", "AI 工具 B"])]
    data = radar_feed.build(hot_groups=hot, vertical_groups=[], prefs=prefs(categories=["ai"]),
                            categories=radar_categories.BUILTIN,
                            history_path=history_path, persona="测试", now=now)
    by_title = {row["title"]: row for row in data["opportunities"]}
    # A 从第 3 名升到第 1 名；B 从第 1 名掉到第 2 名。
    assert by_title["AI 工具 A"]["rising"].startswith("↑")
    assert by_title["AI 工具 B"]["rising"].startswith("↓")
    assert by_title["AI 工具 A"]["score"] > by_title["AI 工具 B"]["score"]


def test_feed_vertical_items_are_labeled_and_sorted(tmp_path):
    vertical = [{
        "platform": "ithome", "label": "IT之家", "error": None, "fetched_at": None,
        "items": [
            {"id": "v1", "title": "阿里成立企业 AI 事业部", "url": "https://example.com/v1",
             "published_at": "2026-12-09T01:00:00+00:00", "hot": ""},
            {"id": "v2", "title": "蚂蚁开源决策模型", "url": "https://example.com/v2",
             "published_at": "2026-12-09T03:00:00+00:00", "hot": ""},
        ],
    }]
    data = build(tmp_path, [], vertical=vertical, categories=["ai"])
    assert data["counts"]["vertical"] == 2
    assert [row["title"] for row in data["vertical"]] == ["蚂蚁开源决策模型", "阿里成立企业 AI 事业部"]
    assert all(row["kind"] == "vertical" and "原文" in row["why"] for row in data["vertical"])


def test_feed_attributes_vertical_sources_to_their_own_category(tmp_path):
    """垂类源本身代表一个方向：量子位的稿子标题里没写「AI」也要算 AI。"""
    vertical = [{
        "platform": "qbitai", "label": "量子位", "error": None, "fetched_at": None,
        "items": [{"id": "v1", "title": "千问创作上线 HappyWan，首次生成限时免费",
                   "url": "https://example.com/v1", "published_at": None, "hot": ""}],
    }]
    data = radar_feed.build(
        hot_groups=[], vertical_groups=vertical, prefs=prefs(categories=["ai"]),
        categories=radar_categories.BUILTIN, history_path=tmp_path / "h.json",
        persona="测试", vertical_categories={"qbitai": ["ai"]}, now=time.time())
    assert data["counts"]["vertical"] == 1
    row = data["vertical"][0]
    assert [c["id"] for c in row["categories"]] == ["ai"]
    assert "垂类源" in row["why"]


def test_feed_still_uses_cached_items_when_a_source_reports_busy(tmp_path):
    """「采集器正在工作」时手上有旧数据，那一列不能凭空消失（微博/抖音曾整列不见）。"""
    hot = [group("weibo", "微博", ["OpenAI 发布新模型"], error={"code": "busy", "message": "采集器正在工作"})]
    data = build(tmp_path, hot, categories=["ai"])
    assert data["counts"]["platforms"] == 1, "有缓存条目就要保留这一列"
    assert [row["title"] for row in data["opportunities"]] == ["OpenAI 发布新模型"]
    assert data["warnings"], "同时仍然提醒用户这次没采到新的"


def test_feed_reports_source_errors_as_warnings(tmp_path):
    hot = [group("weibo", "微博", [], error={"code": "isolation_failed", "message": "无法建立采集隔离"})]
    data = build(tmp_path, hot)
    assert data["warnings"] and "微博" in data["warnings"][0]
    assert data["counts"]["opportunities"] == 0


def test_counts_match_the_returned_lists(tmp_path):
    """页签上的数字必须等于列表里真正返回的条数（曾经 70 vs 60 对不上）。"""
    hot = [group("weibo", "微博", [f"AI 工具第{i}号" for i in range(80)])]
    data = build(tmp_path, hot, categories=["ai"])
    assert data["counts"]["opportunities"] == len(data["opportunities"])
    assert data["counts"]["vertical"] == len(data["vertical"])


def test_feed_global_view_keeps_unfiltered_items(tmp_path):
    hot = [group("weibo", "微博", ["OpenAI 发布新模型", "某明星恋情曝光"])]
    data = build(tmp_path, hot, categories=["ai"])
    global_titles = [row["title"] for view in data["global"] for row in view["items"]]
    assert "某明星恋情曝光" in global_titles, "没命中垂类的条目仍然留在全网视图里，只是不进机会列表"


# ---- 接口隔离 -----------------------------------------------------------

def test_radar_api_leaves_classic_endpoint_untouched(tmp_path, monkeypatch):
    """实验版只能新增，原版 /api/trends 的输出必须一模一样。"""
    import app as web
    from fastapi.testclient import TestClient
    from follvkit.trends import service as service_module
    from follvkit.trends.protocol import validate_payload, utc_now

    monkeypatch.setattr(service_module, "collect", lambda source, env: validate_payload(
        {"version": 1, "fetched_at": utc_now(),
         "items": [{"title": "OpenAI 发布新模型", "url": "https://example.com/a"}]}))
    monkeypatch.setattr(web, "_TREND_SERVICE", service_module.TrendService())
    monkeypatch.setattr(web, "_radar_vertical_sources", lambda root: [])
    monkeypatch.setattr(web, "RADAR_HISTORY_FILE", tmp_path / "history.json")
    local = "http://127.0.0.1:7860"
    with TestClient(web.app, base_url=local, headers={"Origin": local}) as client:
        before = client.get("/api/trends?limit=5").json()
        assert client.get("/api/radar/categories").status_code == 200
        assert client.get("/api/radar/feed?persona=").status_code == 200
        after = client.get("/api/trends?limit=5").json()
    assert [g["items"] for g in before["trends"]] == [g["items"] for g in after["trends"]]
    assert set(before) == set(after), "原版响应字段不能被实验版改动"


def test_radar_feed_queues_collection_instead_of_returning_busy(tmp_path, monkeypatch):
    """8 个源、4 个采集槽：排队必须一列不少。

    回归保护——之前 8 个 gather 一起撞上 0.1 秒的槽等待，一半当场拿 busy，
    首屏永远少两列、垂类信号整块为空。
    """
    import app as web
    from fastapi.testclient import TestClient
    import threading

    class SlowService:
        def __init__(self):
            self.active = 0
            self.peak = 0
            self.lock = threading.Lock()

        def get(self, source, environment, limit=12, *, refresh=False):
            with self.lock:
                self.active += 1
                self.peak = max(self.peak, self.active)
            time.sleep(0.15)
            with self.lock:
                self.active -= 1
            return {"platform": source["id"], "label": source["id"], "items": [
                {"id": "x", "title": "AI 又有新东西", "url": "https://example.com/x", "hot": "1"}],
                "ok": True, "status": "fresh", "stale": False,
                "fetched_at": "2026-12-09T00:00:00+00:00", "last_attempt_at": 0, "error": None}

    hot = [{"id": f"hot{i}", "label": f"榜单{i}", "default": True} for i in range(5)]
    vertical = [{"id": f"v{i}", "label": f"垂类{i}"} for i in range(3)]
    service = SlowService()
    monkeypatch.setattr(web, "_trend_registry", lambda: (hot, {}, []))
    monkeypatch.setattr(web, "_radar_vertical_sources", lambda root: vertical)
    monkeypatch.setattr(web, "_radar_vertical_categories", lambda: {})
    monkeypatch.setattr(web, "_TREND_SERVICE", service)
    monkeypatch.setattr(web, "RADAR_HISTORY_FILE", tmp_path / "history.json")

    local = "http://127.0.0.1:7860"
    with TestClient(web.app, base_url=local, headers={"Origin": local}) as client:
        data = client.get("/api/radar/feed?persona=").json()

    assert data["counts"]["platforms"] == 5 and data["counts"]["vertical"] == 3
    assert data["warnings"] == [], "排队之后不该再有 busy"
    assert service.peak <= web.RADAR_COLLECT_CONCURRENCY, "并发要压到槽位以下"


def test_radar_prefs_endpoint_rejects_unknown_persona(tmp_path, monkeypatch):
    import app as web
    from fastapi.testclient import TestClient

    monkeypatch.setattr(web, "PROFILES_DIR", tmp_path)
    local = "http://127.0.0.1:7860"
    with TestClient(web.app, base_url=local, headers={"Origin": local}) as client:
        assert client.put("/api/radar/prefs?persona=../x", json={"categories": ["ai"]}).status_code == 400
        assert client.put("/api/radar/prefs?persona=不存在", json={"categories": ["ai"]}).status_code == 400
        assert client.put("/api/radar/prefs?persona=", json={"categories": ["ai"]}).status_code == 400
