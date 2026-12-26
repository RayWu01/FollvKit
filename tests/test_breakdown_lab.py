"""旧「爆款拆解」历史存档：只读兼容（查看 / 删除 / 送入选题库），不再新建旧式拆解。

核心回归点：
- 旧存档结果落盘可读，列表不返回全文、详情返回全文、坏文件不拖垮页面；
- 旧 API 只读：POST 新建与 retry 一律 405，不写入旧存档，也不调用模型；
- 删除与送入选题库保留兼容；
- 新「爆款拆解」写独立存储时不改动旧存档一字。
"""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))
import app as web


@pytest.fixture
def lab(tmp_path, monkeypatch):
    """独立的拆解存档 + 选题库 + 画像，不碰真实 outputs。"""
    monkeypatch.setattr(web, "OUTPUTS_DIR", tmp_path / "outputs")
    monkeypatch.setattr(web, "BREAKDOWNS_LAB_FILE", tmp_path / "outputs" / "_breakdowns_lab.json")
    monkeypatch.setattr(web, "IDEAS_FILE", tmp_path / "outputs" / "_ideas.json")
    monkeypatch.setattr(web, "_BREAKDOWNS_LAB_LOCK", threading.Lock())
    local = "http://127.0.0.1:7860"
    with TestClient(web.app, base_url=local, headers={"Origin": local}) as client:
        yield client


def _seed(**over):
    item = web._breakdown_norm({"id": "b1", "title": "标题", "input": "原文", "created": 100, **over})
    web._breakdown_upsert(item)
    return item


def test_empty_lab_returns_empty_list(lab):
    res = lab.get("/api/breakdowns/lab")
    assert res.status_code == 200
    assert res.json() == {"items": []}


def test_list_excludes_full_result(lab):
    """列表不带全文：几十条 2000+ 字的结果会把列表接口拖重。"""
    _seed(state="done", result="六段全文" * 100)
    items = lab.get("/api/breakdowns/lab").json()["items"]
    assert len(items) == 1
    assert "result" not in items[0]
    assert items[0]["result_len"] == 400


def test_detail_returns_full_result(lab):
    _seed(state="done", result="六段全文")
    detail = lab.get("/api/breakdowns/lab/b1").json()
    assert detail["result"] == "六段全文"


def test_detail_missing_is_404(lab):
    assert lab.get("/api/breakdowns/lab/nope").status_code == 404


def test_old_create_is_readonly_and_does_not_persist(lab):
    """旧 API 只读兼容：POST 新建被拒绝，不能产生新的旧式拆解。"""
    res = lab.post("/api/breakdowns/lab", json={"input": "第一行标题\n正文", "persona": "p1"})
    assert res.status_code == 405
    assert "只读" in res.json()["detail"] or "不再新建" in res.json()["detail"]
    assert web._breakdown_read() == []
    assert not Path(web.BREAKDOWNS_LAB_FILE).exists()


def test_old_retry_is_readonly(lab):
    """旧记录只读：即使有原始输入也不能重跑旧式 AI 拆解。"""
    _seed(id="old", state="failed", input="原文")
    res = lab.post("/api/breakdowns/lab/old/retry")
    assert res.status_code == 405
    assert "只读" in res.json()["detail"]
    item = web._breakdown_get("old")
    assert item["state"] == "failed"


def test_startup_marks_stale_running_interrupted(lab):
    """服务重启后不能让页面永远转圈。"""
    _seed(id="stale", state="running")
    web._breakdown_mark_interrupted()
    item = web._breakdown_get("stale")
    assert item["state"] == "interrupted"
    assert "中断" in item["error"]


def test_delete_removes_only_that_record(lab):
    _seed(id="keep", state="done", result="a")
    _seed(id="drop", state="done", result="b", created=200)
    assert lab.delete("/api/breakdowns/lab/drop").json()["deleted"] == "drop"
    ids = [it["id"] for it in web._breakdown_read()]
    assert ids == ["keep"]


def test_save_to_ideas_is_idempotent(lab):
    """重复点「送入选题库」不能在选题库里堆出多份。"""
    _seed(id="b5", state="done", result="模板正文")
    first = lab.post("/api/breakdowns/lab/b5/to-ideas").json()
    second = lab.post("/api/breakdowns/lab/b5/to-ideas").json()
    assert first["already"] is False
    assert second["already"] is True
    assert first["idea_id"] == second["idea_id"]
    assert len(web._read_ideas()) == 1
    assert web._read_ideas()[0]["source"] == "爆款拆解"


def test_save_to_ideas_rejects_unfinished(lab):
    _seed(id="b6", state="running")
    assert lab.post("/api/breakdowns/lab/b6/to-ideas").status_code == 400


def test_corrupt_file_does_not_break_list(lab):
    """存档文件被手改坏，页面不该整页打不开。"""
    web.OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    web.BREAKDOWNS_LAB_FILE.write_text("{ 这不是 json", encoding="utf-8")
    assert lab.get("/api/breakdowns/lab").json() == {"items": []}


def test_atomic_write_leaves_no_tmp(lab):
    _seed(state="done", result="x")
    tmps = list(Path(web.BREAKDOWNS_LAB_FILE).parent.glob("*.tmp"))
    assert tmps == []


# ---- 保留的历史内部函数回归（不再由 HTTP 路由触发） ----

def test_failed_run_keeps_error_visible(lab, monkeypatch):
    """异常必须转成 failed + 原因，不能静默丢。"""
    _seed(id="b2", state="running")

    def boom(*a, **k):
        raise RuntimeError("模型超时了")
    monkeypatch.setattr(web, "run_agent_sync", boom)

    web._run_breakdown("b2")
    item = web._breakdown_get("b2")
    assert item["state"] == "failed"
    assert "超时" in item["error"]
    assert "重跑" in item["error"]


def test_aborted_session_is_explained_not_cryptic(lab, monkeypatch):
    _seed(id="b7", state="running")

    def boom(*a, **k):
        raise RuntimeError("Agent 协议连接已断开，请检查 CLI 登录、模型与版本")
    monkeypatch.setattr(web, "run_agent_sync", boom)

    web._run_breakdown("b7")
    err = web._breakdown_get("b7")["error"]
    assert "链接" in err
    assert "粘贴正文" in err
    assert "登录、模型与版本" not in err


def test_successful_run_writes_result(lab, monkeypatch):
    _seed(id="b3", state="running")
    monkeypatch.setattr(web, "run_agent_sync", lambda *a, **k: "拆解结果六段")
    web._run_breakdown("b3")
    item = web._breakdown_get("b3")
    assert item["state"] == "done"
    assert item["result"] == "拆解结果六段"
    assert item["error"] == ""


def test_empty_model_output_is_failure_not_success(lab, monkeypatch):
    _seed(id="b4", state="running")
    monkeypatch.setattr(web, "run_agent_sync", lambda *a, **k: "   ")
    web._run_breakdown("b4")
    assert web._breakdown_get("b4")["state"] == "failed"


def test_prompt_tells_agent_to_give_up_on_unreachable_links():
    prompt = web._breakdown_prompt("https://www.xiaohongshu.com/discovery/item/x", "")
    assert "最多尝试抓取" in prompt
    assert "不要反复重试" in prompt or "不要因为抓不到网页就中断" in prompt
    assert "推断" in prompt, "应要求在抓不到时说明是推断"
    for seg in ("一句话概括", "钩子拆解", "结构套路", "为什么会火", "可复制模板", "选题"):
        assert seg in prompt, f"提示词缺少「{seg}」"


def test_prompt_version_bumped_for_link_handling():
    assert web.BREAKDOWN_PROMPT_VERSION >= 2
