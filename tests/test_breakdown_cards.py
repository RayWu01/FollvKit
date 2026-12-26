"""RI-021：四块结论卡、证据不足明示、待验证假设降级与两阶段流程。"""
from __future__ import annotations

import sys
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "web")]

from follvkit.breakdown_studio.service import StudioService
from follvkit.breakdown_studio.store import StudioStoreError

SAMPLE = (
    "【我感觉营养挺均衡的呀…… - 小满的日常 | 小红书】\n"
    "复制本条信息，打开【小红书】App查看精彩内容！"
)
BODY = (
    "我一直觉得自己吃得挺均衡的。\n\n"
    "直到把每天的三餐记下来，才发现早餐几乎只有咖啡和面包，蔬菜少得可怜。\n\n"
    "你们也可以试试记录三天，看看是不是和我一样。"
)
COMMENTS = "@小A：请问怎么记录三餐？\n@小B：求模板\n@小C：我也有同感，收藏了"


@pytest.fixture
def studio(tmp_path):
    ideas: list[dict] = []
    lock = threading.RLock()

    def write(items: list[dict]) -> None:
        ideas[:] = items

    svc = StudioService(
        root=tmp_path / "studio",
        ideas_read=lambda: list(ideas),
        ideas_write=write,
        ideas_lock=lock,
        personas_dir=tmp_path / "profiles",
        synchronous=True,
    )
    return svc, ideas


def _work(svc: StudioService, *, fixture: str = "xhs-login-wall") -> str:
    work_id = svc.create_work({"input": SAMPLE})["work"]["id"]
    svc.collect(work_id, fixture=fixture)
    return work_id


def test_local_run_returns_four_evidence_backed_cards(studio):
    svc, _ = studio
    work_id = _work(svc)
    svc.add_manual(work_id, {"kind": "body", "text": BODY})
    svc.add_manual(work_id, {"kind": "comments", "text": COMMENTS})
    run = svc.create_run(work_id, {
        "planId": "system-quick",
        "settings": {"topic_count": 4},
    })
    cards = run["cards"]
    assert cards["available"] is True
    assert set(cards["blockState"]) == {"summary", "elements", "actions", "ideas"}

    # A) 一句话结论：为什么爆（选题/人群情绪/触发点/形式）+ 证据引用
    summary = cards["summary"]
    assert summary["supported"] is True and summary["text"].strip()
    assert set(summary["why"]) == {"topic", "emotion", "trigger", "format"}
    assert summary["why"]["topic"]["supported"] is True
    assert summary["why"]["trigger"]["supported"] is True
    assert summary["evidence"], "一句话结论必须附带可回查证据"

    # B) 爆款要素拆解：2–4 条「做法 → 为什么有效 → 证据」
    assert 2 <= len(cards["elements"]) <= 4
    for row in cards["elements"]:
        assert row["action"] and row["why"]
        assert row["evidence"]
    # C) 可复刻动作：2–4 条，带所需材料/难度
    assert 2 <= len(cards["actions"]) <= 4
    for row in cards["actions"]:
        assert row["title"] and row["detail"]
        assert row["materials"] and row["difficulty"]
        assert row["evidence"]
    # D) 可复用 idea：2–5 条衍生选题
    assert 2 <= len(cards["ideas"]) <= 5
    for row in cards["ideas"]:
        assert row["id"] and row["title"]
        assert row["evidence"]

    # 所有卡片证据都必须能回到本次快照材料原文
    snapshot_text = {m["id"]: m.get("text") or "" for m in run["snapshotMaterials"]}
    all_evidence = (
        summary["evidence"]
        + [ev for row in cards["elements"] for ev in row["evidence"]]
        + [ev for row in cards["actions"] for ev in row["evidence"]]
        + [ev for row in cards["ideas"] for ev in row["evidence"]]
    )
    for ev in all_evidence:
        assert ev["materialId"] in snapshot_text
        assert ev["quote"] in snapshot_text[ev["materialId"]]


def test_insufficient_materials_are_explicit(studio):
    svc, _ = studio
    work_id = _work(svc)  # 样张只有标题，正文被登录页挡住
    run = svc.create_run(work_id, {"planId": "system-quick"})
    cards = run["cards"]
    assert "材料不足，无法判断（缺：" in cards["missingText"]
    assert "正文" in cards["missing"] and "评论" in cards["missing"]
    assert cards["summary"]["why"]["emotion"]["supported"] is False
    assert "材料不足，无法判断（缺：" in cards["summary"]["why"]["emotion"]["text"]
    assert "补充" in cards["summary"]["why"]["emotion"]["text"] or "缺：" in cards["summary"]["why"]["emotion"]["text"]


def test_hypotheses_are_downgraded_to_limitations(studio):
    svc, _ = studio
    work_id = _work(svc)
    run = svc.create_run(work_id, {"planId": "system-quick"})
    cards = run["cards"]
    hypothesis_texts = [f["text"] for f in run["findings"] if f["kind"] == "hypothesis"]
    assert hypothesis_texts, "标题-only 本地分析应仍有待验证假设"
    limitation_texts = [item["text"] for item in cards["limitations"]]
    assert any(text in limitation_texts for text in hypothesis_texts)
    assert "降级" in cards["limitationsNote"] or "局限" in cards["limitationsNote"]
    # 核心四块里不能出现原 hypothesis 的堆砌
    core_blob = " ".join(
        [cards["summary"]["text"]]
        + [row["action"] for row in cards["elements"]]
        + [row["detail"] for row in cards["actions"]]
    )
    for text in hypothesis_texts:
        if "反转" in text:
            assert text not in core_blob
    # D 里的选题候选是 idea，不是待验证假设；不进入 elements
    assert all(row["kind"] != "hypothesis" for row in cards["elements"])


def test_export_card_idea_is_idempotent_and_readable(studio):
    svc, ideas = studio
    work_id = _work(svc)
    run = svc.create_run(work_id, {"planId": "system-quick"})
    run_id = run["run"]["id"]
    idea = run["cards"]["ideas"][0]
    first = svc.export_card_idea(run_id, {"idea_id": idea["id"]})
    second = svc.export_card_idea(run_id, {"idea_id": idea["id"]})
    assert first["status"] == "delivered"
    assert second["already"] is True
    assert len(ideas) == 1
    written = ideas[0]
    assert written["title"] == idea["title"]
    assert written["source"] == "爆款拆解"
    assert written["source_key"].startswith("bs-idea:")
    assert "角度" in written["note"] or "依据" in written["note"]
    assert "#/breakdown/work/" in written["note"]


def test_markdown_report_puts_four_blocks_before_detailed_pool(studio):
    svc, _ = studio
    work_id = _work(svc)
    svc.add_manual(work_id, {"kind": "body", "text": BODY})
    run = svc.create_run(work_id, {"planId": "system-quick"})
    report = svc.export_markdown(work_id, run["run"]["id"])["markdown"]
    for heading in ("## 一句话结论", "## 爆款要素拆解", "## 可复刻动作",
                    "## 可复用 idea", "## 局限说明", "## 详细分析 / 证据池"):
        assert heading in report
    assert report.index("## 一句话结论") < report.index("## 详细分析 / 证据池")
    assert "待验证假设（局限）" in report


def test_stage_a_collect_never_calls_agent_or_creates_run(tmp_path):
    calls: list[str] = []
    lock = threading.RLock()

    def runner(prompt, **kwargs):
        calls.append(prompt)
        return "{}"

    svc = StudioService(
        root=tmp_path / "studio",
        ideas_read=lambda: [],
        ideas_write=lambda items: None,
        ideas_lock=lock,
        personas_dir=tmp_path / "profiles",
        agent_runner=runner,
        agent_info=lambda: {"available": True, "runtime": "fake", "model": "fake-model"},
        synchronous=True,
    )
    work_id = svc.create_work({"input": SAMPLE})["work"]["id"]
    collected = svc.collect(work_id, fixture="xhs-login-wall")
    assert collected["materials"]
    assert calls == [], "阶段 A 脚本抓取不得调用模型"
    assert svc.list_runs(work_id)["items"] == [], "阶段 A 不得自动创建分析运行"

    local_preview = svc.preview(work_id, {"planId": "system-quick", "settings": {"engine": "local"}})
    assert local_preview["estimate"]["callsModel"] is False
    assert local_preview["estimate"]["totalTokens"] == 0
    agent_preview = svc.preview(work_id, {"planId": "system-quick", "settings": {"engine": "agent"}})
    assert agent_preview["estimate"]["callsModel"] is True
    assert agent_preview["estimate"]["totalTokens"] > 0
    assert agent_preview["external"]["sendsMaterials"] is True
    assert calls == [], "预览阶段 B 也不得调用模型"


def test_stage_b_requires_explicit_authorization_and_unavailable_agent_is_explicit(tmp_path):
    ran: list[str] = []
    lock = threading.RLock()
    state = {"available": False}

    def runner(prompt, **kwargs):
        ran.append(prompt)
        return (
            '{"dimensionId":"title","status":"done","findings":[{"kind":"fact",'
            '"text":"标题有第一人称","evidence":[{"materialId":"'
            + str(kwargs.get("session_id") or "") + '","quote":"x"}]}]}'
        )

    svc = StudioService(
        root=tmp_path / "studio",
        ideas_read=lambda: [],
        ideas_write=lambda items: None,
        ideas_lock=lock,
        personas_dir=tmp_path / "profiles",
        agent_runner=runner,
        agent_info=lambda: {
            "available": state["available"], "runtime": "fake",
            "model": "fake-model", "note": "未安装 Agent",
        },
        synchronous=True,
    )
    work_id = svc.create_work({"input": SAMPLE})["work"]["id"]
    svc.collect(work_id, fixture="xhs-login-wall")

    # 未明确授权：拒绝外发/调用模型
    with pytest.raises(StudioStoreError, match="授权"):
        svc.create_run(work_id, {
            "planId": "system-quick",
            "settings": {"engine": "agent"},
            "authorizeExternal": False,
        })
    # 无可用 Agent：明确报错，不静默降级
    with pytest.raises(StudioStoreError, match="没有可用|不可用"):
        svc.create_run(work_id, {
            "planId": "system-quick",
            "settings": {"engine": "agent"},
            "authorizeExternal": True,
        })
    assert ran == []

    # 有可用 Agent 且确认后才调用模型
    state["available"] = True
    run = svc.create_run(work_id, {
        "planId": "system-quick",
        "settings": {"engine": "agent"},
        "authorizeExternal": True,
    })
    assert run["run"]["status"] in {"success", "partial", "failed"}
    assert ran, "用户确认后阶段 B 才调用分析模型"


def test_http_card_idea_route_and_legacy_readonly(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    import app as web

    monkeypatch.setattr(web, "OUTPUTS_DIR", tmp_path / "outputs")
    monkeypatch.setattr(web, "IDEAS_FILE", tmp_path / "outputs" / "_ideas.json")
    monkeypatch.setattr(web, "BREAKDOWNS_LAB_FILE", tmp_path / "outputs" / "_breakdowns_lab.json")
    monkeypatch.setattr(web, "SCHEDULE_FILE", tmp_path / "outputs" / "_schedule.json")
    monkeypatch.setattr(web, "PROFILES_DIR", tmp_path / "profiles")
    web._STUDIO_SYNC = True
    web._studio_reset()
    local = "http://127.0.0.1:7860"
    try:
        with TestClient(web.app, base_url=local, headers={"Origin": local}) as client:
            created = client.post("/api/breakdown-studio/works", json={"input": SAMPLE})
            work_id = created.json()["work"]["id"]
            client.post(f"/api/breakdown-studio/works/{work_id}/collect",
                        json={"fixture": "xhs-login-wall"})
            run = client.post(f"/api/breakdown-studio/works/{work_id}/runs",
                              json={"planId": "system-quick"}).json()
            assert run["cards"]["ideas"]
            idea = run["cards"]["ideas"][0]
            first = client.post(f"/api/breakdown-studio/runs/{run['run']['id']}/ideas",
                                json={"idea_id": idea["id"]})
            assert first.status_code == 200, first.text
            assert first.json()["status"] == "delivered"
            second = client.post(f"/api/breakdown-studio/runs/{run['run']['id']}/ideas",
                                 json={"idea_id": idea["id"]})
            assert second.json()["already"] is True
            assert len(web._read_ideas()) == 1

            old_create = client.post("/api/breakdowns/lab", json={"input": "旧式新建"})
            assert old_create.status_code == 405
            assert client.get("/api/breakdowns/lab").json()["items"] == []
    finally:
        web._studio_reset()
