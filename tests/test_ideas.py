import json

import pytest
import web.app as web
from tests.test_agent_harnesses import sandbox


@pytest.fixture
def ideas(sandbox, monkeypatch, tmp_path):
    monkeypatch.setattr(web, "IDEAS_FILE", tmp_path / "ideas.json")
    return sandbox


def test_old_three_state_records_are_readable_and_migrated(ideas):
    web.IDEAS_FILE.write_text(json.dumps([
        {"id": "old-1", "title": "旧待做", "status": "pending", "created": 100},
        {"id": "old-2", "title": "旧进行中", "status": "doing", "created": 200},
        {"id": "old-3", "title": "旧已完成", "status": "done", "created": 300},
    ], ensure_ascii=False), encoding="utf-8")

    items = ideas.get("/api/ideas").json()
    assert [it["title"] for it in items] == ["旧待做", "旧进行中", "旧已完成"]
    # done 是终态：读出来就是 used，不再循环回 pending
    assert [it["status"] for it in items] == ["pending", "doing", "used"]
    # 缺的字段由归一化补齐，前端永远拿到完整形状
    for it in items:
        assert {"updated", "position", "scheduled", "schedule_id"} <= set(it)


def test_unknown_status_falls_back_instead_of_500(ideas):
    item = ideas.post("/api/ideas", json={"title": "x"}).json()
    assert ideas.put(f"/api/ideas/{item['id']}", json={"status": "bogus"}).json()["status"] == "pending"


def test_status_moves_through_five_states(ideas):
    item = ideas.post("/api/ideas", json={"title": "拖一下"}).json()
    for status in ("shortlisted", "doing", "used", "parked"):
        moved = ideas.put(f"/api/ideas/{item['id']}", json={"status": status}).json()
        assert moved["status"] == status
        stored = next(it for it in ideas.get("/api/ideas").json() if it["id"] == item["id"])
        assert stored["status"] == status


def test_partial_patch_keeps_other_fields(ideas):
    url = "https://example.com/%61?ref=one&lang=zh#section"
    item = ideas.post("/api/ideas", json={"title": "选题", "source": "热点来源", "source_url": url}).json()
    edited = ideas.put(f"/api/ideas/{item['id']}", json={"note": "补一句"}).json()
    assert edited["note"] == "补一句"
    # 只改备注时，标题和来源链接都必须原样保留（旧前端测试守的就是这条）
    assert edited["title"] == item["title"]
    assert edited["source_url"] == url
    assert edited["source"] == "热点来源"


def test_duplicate_source_url_returns_existing(ideas):
    url = "https://example.com/hot/1"
    first = ideas.post("/api/ideas", json={"title": "热点", "source_url": url}).json()
    second = ideas.post("/api/ideas", json={"title": "同一条热点", "source_url": url}).json()
    assert first.get("duplicate") is None
    assert second["duplicate"] is True
    assert second["id"] == first["id"]
    assert len(ideas.get("/api/ideas").json()) == 1


def test_new_card_lands_on_top_of_its_column(ideas):
    a = ideas.post("/api/ideas", json={"title": "先来"}).json()
    b = ideas.post("/api/ideas", json={"title": "后到"}).json()
    pending = [it["title"] for it in ideas.get("/api/ideas").json() if it["status"] == "pending"]
    assert pending[:2] == ["后到", "先来"]
    assert b["position"] < a["position"]


def test_schedule_fields_roundtrip_and_validation(ideas):
    item = ideas.post("/api/ideas", json={"title": "排一条"}).json()
    saved = ideas.put(f"/api/ideas/{item['id']}", json={
        "scheduled": "2026-12-20", "schedule_id": "abc123",
    }).json()
    assert saved["scheduled"] == "2026-12-20" and saved["schedule_id"] == "abc123"

    cleared = ideas.put(f"/api/ideas/{item['id']}", json={"scheduled": "", "schedule_id": ""}).json()
    assert cleared["scheduled"] == "" and cleared["schedule_id"] == ""

    assert ideas.put(f"/api/ideas/{item['id']}", json={"scheduled": "12/20"}).status_code == 422


def test_restore_keeps_position_for_undo(ideas):
    a = ideas.post("/api/ideas", json={"title": "甲"}).json()
    b = ideas.post("/api/ideas", json={"title": "乙"}).json()
    ideas.delete(f"/api/ideas/{b['id']}")
    restored = ideas.post("/api/ideas", json={
        "title": b["title"], "status": b["status"], "position": b["position"],
    }).json()
    assert restored["position"] == b["position"]
    order = [it["title"] for it in ideas.get("/api/ideas").json() if it["status"] == "pending"]
    assert order[:2] == ["乙", "甲"]


def test_delete_then_404(ideas):
    item = ideas.post("/api/ideas", json={"title": "要删的"}).json()
    assert ideas.delete(f"/api/ideas/{item['id']}").status_code == 200
    assert ideas.delete(f"/api/ideas/{item['id']}").status_code == 404


def test_breakdown_save_writes_full_five_state_shape(ideas, monkeypatch):
    """爆款拆解「存入选题库」走的是后端直调，必须和手动新建写出同一种记录。"""
    result = "## 拆解结果\n钩子/结构/原因"
    monkeypatch.setattr(web, "_breakdown_get", lambda bid: {
        "id": bid, "title": "样本", "state": "done", "result": result, "idea_id": "",
    })
    monkeypatch.setattr(web, "_breakdown_upsert", lambda item: None)

    saved = ideas.post("/api/breakdowns/lab/b1/to-ideas").json()
    assert saved["already"] is False
    idea = next(it for it in ideas.get("/api/ideas").json() if it["id"] == saved["idea_id"])
    assert idea["note"] == result
    assert idea["source"] == "爆款拆解"
    assert idea["status"] == "pending"
    assert {"updated", "position", "scheduled", "schedule_id"} <= set(idea)
    assert idea["source_url"] == ""
