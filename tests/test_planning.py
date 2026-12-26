"""多账号 / 内容项目 / 栏目规划的服务端验收（对应 02-验收清单 A/B/C/D 组）。

所有用例都在临时数据目录里跑：选题库与规划库都被 monkeypatch 到 tmp_path，
不会读写真实用户资料。AI 一律用测试替身，不触发真实模型调用。
"""

import json
import threading
import time

import pytest
import web.app as web
import web.planning as planning_api
from tests.test_agent_harnesses import sandbox


@pytest.fixture
def plan(sandbox, monkeypatch, tmp_path):
    monkeypatch.setattr(web, "IDEAS_FILE", tmp_path / "ideas.json")
    monkeypatch.setattr(planning_api, "PLANNING_FILE", tmp_path / "_planning.json")
    monkeypatch.setattr(planning_api, "_AI_RUNNER", None)
    return sandbox


# ---------------------------------------------------------------------------
# 构造样本
# ---------------------------------------------------------------------------


def project(client, name):
    response = client.post("/api/planning/projects", json={"name": name})
    assert response.status_code == 200, response.text
    return response.json()


def account(client, platform, name, mode="independent", project_id=None, **kwargs):
    response = client.post("/api/planning/accounts", json={
        "platform": platform, "display_name": name, "mode": mode,
        "project_id": project_id, **kwargs,
    })
    assert response.status_code == 200, response.text
    return response.json()


def series(client, project_id, name, scope_mode="all", account_ids=(), target=None,
           frequency=None):
    response = client.post("/api/planning/series", json={
        "project_id": project_id, "name": name, "scope_mode": scope_mode,
        "account_ids": list(account_ids),
        "default_frequency": frequency or {"times": 2, "weeks": 1},
        "reserve_target": target,
    })
    assert response.status_code == 200, response.text
    return response.json()


def idea(client, title, status="pending", scope=None, scope_id=None, series_id="",
         source_url="", **kwargs):
    payload = {"title": title, "status": status, **kwargs}
    if scope:
        payload.update({"scope": scope, "scope_id": scope_id})
    if series_id:
        payload["series_id"] = series_id
    if source_url:
        payload["source_url"] = source_url
    response = client.post("/api/ideas", json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def sample(client):
    """固定样本：A 科技（甲小红书 / 乙抖音）、B 家居（丙小红书，同昵称）、C 摄影、待整理。"""
    a = project(client, "A 科技")
    b = project(client, "B 家居")
    c = project(client, "C 摄影")
    jia = account(client, "小红书", "小 R", mode="shared", project_id=a["id"])["account"]
    # 与甲同平台、同昵称，仍必须是两个不同的身份。
    bing = account(client, "小红书", "小 R", mode="shared", project_id=b["id"])["account"]
    yi = account(client, "抖音", "小 R 的抖音", mode="shared", project_id=a["id"])["account"]
    s = series(client, a["id"], "实测", target=5)
    t = series(client, a["id"], "图文技巧", scope_mode="selected", account_ids=[jia["id"]], target=1)
    u = series(client, b["id"], "收纳", scope_mode="selected", account_ids=[bing["id"]], target=1)
    statuses = ["pending", "shortlisted", "doing", "used", "parked"]
    for index, status in enumerate(statuses):
        idea(client, f"S{index + 1}", status=status, scope="project", scope_id=a["id"],
             series_id=s["id"])
    scheduled = idea(client, "S6", status="pending", scope="project", scope_id=a["id"],
                     series_id=s["id"])
    client.put(f"/api/ideas/{scheduled['id']}", json={
        "scheduled": "2026-12-20", "schedule_id": "sch-1"})
    only_id = idea(client, "S7", status="shortlisted", scope="project", scope_id=a["id"],
                   series_id=s["id"])
    client.put(f"/api/ideas/{only_id['id']}", json={"schedule_id": "sch-2"})
    idea(client, "T1", status="pending", scope="project", scope_id=a["id"], series_id=t["id"])
    idea(client, "自由题", status="pending", scope="project", scope_id=a["id"])
    idea(client, "U1", status="pending", scope="project", scope_id=b["id"], series_id=u["id"])
    return {"A": a, "B": b, "C": c, "jia": jia, "yi": yi, "bing": bing,
            "S": s, "T": t, "U": u}


def series_names(client, scope, scope_id=None):
    params = {"scope": scope}
    if scope_id:
        params["scope_id"] = scope_id
    response = client.get("/api/planning/series", params=params)
    assert response.status_code == 200, response.text
    return [item["name"] for item in response.json()["items"]]


def summary(client, scope, scope_id=None):
    params = {"scope": scope}
    if scope_id:
        params["scope_id"] = scope_id
    response = client.get("/api/planning/summary", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    return (data["series_active"], data["available"], data["shortage"])


# ---------------------------------------------------------------------------
# A01 / A02：零账号探索与添加账号
# ---------------------------------------------------------------------------


def test_zero_account_project_can_hold_series_and_ideas_across_restart(plan):
    c = project(plan, "C 摄影")
    s = series(plan, c["id"], "器材", target=2)
    created = idea(plan, "零账号也能存题", scope="project", scope_id=c["id"], series_id=s["id"])
    assert created["project_id"] == c["id"]

    # 模拟重启：重新从磁盘读规划库与选题库。
    planning_api._file().read_text(encoding="utf-8")
    stored = json.loads(web.IDEAS_FILE.read_text(encoding="utf-8"))
    assert stored[0]["project_id"] == c["id"]
    assert stored[0]["series_id"] == s["id"]
    response = plan.get("/api/planning/series", params={"scope": "project", "scope_id": c["id"]})
    assert [item["name"] for item in response.json()["items"]] == ["器材"]
    # 仍然没有任何账号
    assert plan.get("/api/planning/accounts").json() == []


def test_add_account_modes_and_double_submit_only_create_once(plan):
    a = project(plan, "A 科技")
    independent = account(plan, "小红书", "甲")
    assert independent["project"]["name"] == "甲"
    undecided = account(plan, "抖音", "乙", mode="undecided")
    assert undecided["project"]["name"] == "乙"
    assert independent["project"]["id"] != undecided["project"]["id"]

    shared = account(plan, "B站", "丙", mode="shared", project_id=a["id"])
    assert shared["account"]["project_id"] == a["id"]
    assert len(plan.get("/api/planning/projects").json()) == 3

    key = "add-once-1"
    first = plan.post("/api/planning/accounts", json={
        "platform": "小红书", "display_name": "重复提交", "mode": "independent",
        "idempotency_key": key,
    }).json()
    second = plan.post("/api/planning/accounts", json={
        "platform": "小红书", "display_name": "重复提交", "mode": "independent",
        "idempotency_key": key,
    }).json()
    assert first["account"]["id"] == second["account"]["id"]
    assert second["replayed"] is True
    names = [a["display_name"] for a in plan.get("/api/planning/accounts").json()]
    assert names.count("重复提交") == 1


def test_account_identity_cannot_be_platform_name(plan):
    response = plan.post("/api/planning/accounts", json={
        "platform": "小红书", "display_name": "小红书", "mode": "independent"})
    assert response.status_code == 422
    assert plan.get("/api/planning/accounts").json() == []


# ---------------------------------------------------------------------------
# A03 / A04：范围可见性
# ---------------------------------------------------------------------------


def test_scope_filters_series_and_ideas_without_leaking(plan):
    data = sample(plan)
    assert series_names(plan, "all") == ["实测", "图文技巧", "收纳"]
    assert series_names(plan, "project", data["A"]["id"]) == ["实测", "图文技巧"]
    assert series_names(plan, "account", data["jia"]["id"]) == ["实测", "图文技巧"]
    assert series_names(plan, "account", data["yi"]["id"]) == ["实测"]
    assert series_names(plan, "account", data["bing"]["id"]) == ["收纳"]
    assert series_names(plan, "project", data["C"]["id"]) == []

    # 甲与丙同平台同昵称，但身份不同：丙看不到 A 的题。
    assert data["jia"]["platform"] == data["bing"]["platform"]
    assert data["jia"]["display_name"] == data["bing"]["display_name"]
    assert data["jia"]["id"] != data["bing"]["id"]

    def titles(scope, scope_id):
        return [it["title"] for it in plan.get(
            "/api/ideas", params={"scope": scope, "scope_id": scope_id}).json()]

    yi_titles = titles("account", data["yi"]["id"])
    assert "自由题" in yi_titles        # 项目自由题对同项目账号可见
    assert "T1" not in yi_titles        # 乙不参与「图文技巧」
    assert "U1" in titles("account", data["bing"]["id"])
    assert "S1" not in titles("account", data["bing"]["id"])
    assert len(titles("account", data["jia"]["id"])) == 9   # S 7 + T 1 + 自由题


def test_invalid_scope_id_is_404_and_all_still_works(plan):
    sample(plan)
    assert plan.get("/api/planning/series", params={
        "scope": "account", "scope_id": "missing"}).status_code == 404
    assert plan.get("/api/planning/summary", params={
        "scope": "project", "scope_id": "missing"}).status_code == 404
    assert summary(plan, "all") == (3, 4, 1)


# ---------------------------------------------------------------------------
# B01 / B02：摘要与储备
# ---------------------------------------------------------------------------


def test_summary_counts_per_scope_and_shared_not_double_counted(plan):
    data = sample(plan)
    assert summary(plan, "all") == (3, 4, 1)
    assert summary(plan, "project", data["A"]["id"]) == (2, 3, 1)
    assert summary(plan, "account", data["jia"]["id"]) == (2, 3, 1)
    assert summary(plan, "account", data["yi"]["id"]) == (1, 2, 1)
    assert summary(plan, "account", data["bing"]["id"]) == (1, 1, 0)
    assert summary(plan, "project", data["C"]["id"]) == (0, 0, 0)


def test_reserve_target_zero_empty_two_six_and_account_frequency_override(plan):
    data = sample(plan)
    s_id = data["S"]["id"]

    def target(value):
        response = plan.patch(f"/api/planning/series/{s_id}", json={"reserve_target": value})
        assert response.status_code == 200, response.text
        return response.json()

    for quiet in (0, None, 2):
        target(quiet)
        assert summary(plan, "all")[2] == 0, f"目标 {quiet} 不应提醒"
    assert target(6)["gap"] == 4
    assert summary(plan, "all")[2] == 1

    # 乙覆盖为每周 1 次；甲仍是栏目默认每周 2 次。
    response = plan.patch(f"/api/planning/series/{s_id}", json={
        "overrides": {"account_id": data["yi"]["id"], "frequency": {"times": 1, "weeks": 1}}})
    assert response.status_code == 200, response.text
    yi_view = next(it for it in plan.get("/api/planning/series", params={
        "scope": "account", "scope_id": data["yi"]["id"]}).json()["items"] if it["id"] == s_id)
    jia_view = next(it for it in plan.get("/api/planning/series", params={
        "scope": "account", "scope_id": data["jia"]["id"]}).json()["items"] if it["id"] == s_id)
    assert yi_view["frequency"] == {"times": 1, "weeks": 1}
    assert jia_view["frequency"] == {"times": 2, "weeks": 1}

    plan.patch(f"/api/planning/series/{s_id}", json={
        "overrides": {"account_id": data["yi"]["id"], "frequency": {}}})
    restored = next(it for it in plan.get("/api/planning/series", params={
        "scope": "account", "scope_id": data["yi"]["id"]}).json()["items"] if it["id"] == s_id)
    assert restored["frequency"] == {"times": 2, "weeks": 1}


def test_reserve_excludes_doing_used_parked_and_any_schedule(plan):
    data = sample(plan)
    view = plan.get("/api/planning/series", params={"scope": "project", "scope_id": data["A"]["id"]}).json()
    s = next(it for it in view["items"] if it["id"] == data["S"]["id"])
    assert s["available"] == 2      # S1 pending + S2 shortlisted；S6 有 scheduled，S7 有 schedule_id
    assert s["gap"] == 3
    assert s["idea_count"] == 7


# ---------------------------------------------------------------------------
# B03 / B04：新建、复制、生命周期
# ---------------------------------------------------------------------------


def test_series_create_defaults_and_validation(plan):
    data = sample(plan)
    # 账号范围新建默认仅当前账号：由前端传 account_ids，服务端校验同项目。
    created = series(plan, data["A"]["id"], "只给甲", scope_mode="selected",
                     account_ids=[data["jia"]["id"]])
    assert created["accounts"][0]["id"] == data["jia"]["id"]

    assert plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "   "}).status_code == 422
    assert plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": " 实测 "}).status_code == 409
    assert plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "负目标", "reserve_target": -1}).status_code == 422
    assert plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "空成员",
        "scope_mode": "selected"}).status_code == 422
    # 跨项目账号不能塞进 selected
    assert plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "跨项目",
        "scope_mode": "selected", "account_ids": [data["bing"]["id"]]}).status_code == 422

    key = "series-once"
    first = plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "幂等栏目", "idempotency_key": key}).json()
    second = plan.post("/api/planning/series", json={
        "project_id": data["A"]["id"], "name": "幂等栏目", "idempotency_key": key}).json()
    assert first["id"] == second["id"] and second["replayed"] is True
    assert [s["name"] for s in plan.get("/api/planning/series").json()["items"]].count("幂等栏目") == 1


def test_copy_has_no_ideas_and_pause_archive_restore(plan):
    data = sample(plan)
    copy = plan.post(f"/api/planning/series/{data['S']['id']}/copy", json={"name": "实测副本"})
    assert copy.status_code == 200
    assert copy.json()["idea_count"] == 0
    assert copy.json()["reserve_target"] == 5

    s_id = data["S"]["id"]
    paused = plan.patch(f"/api/planning/series/{s_id}", json={"status": "paused"}).json()
    assert paused["status"] == "paused"
    # 暂停后不计摘要、不提醒
    assert summary(plan, "all") == (3, 2, 1)
    archived = plan.patch(f"/api/planning/series/{s_id}", json={"status": "archived"}).json()
    assert archived["status"] == "archived"
    assert plan.get("/api/planning/series", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()["match_count"] == 2
    assert plan.get("/api/planning/series", params={
        "scope": "project", "scope_id": data["A"]["id"], "status": "all"}).json()["match_count"] == 3

    # 归档后仍保留原题
    assert len(archived["ideas"] if "ideas" in archived else plan.get(
        f"/api/planning/series/{s_id}").json()["ideas"]) == 7
    restored = plan.patch(f"/api/planning/series/{s_id}", json={"status": "active"}).json()
    assert restored["status"] == "active"
    assert summary(plan, "all") == (4, 4, 2)


# ---------------------------------------------------------------------------
# B05 / B06 / B07：批量归类、共享、并发与越权
# ---------------------------------------------------------------------------


def test_assign_moves_shared_ideas_and_updates_both_views(plan):
    data = sample(plan)
    s_id, t_id = data["S"]["id"], data["T"]["id"]
    # 把 S 的两个可用题移到 T：S 2→0，T 1→3。
    s_ideas = [it for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()
        if it["series_id"] == s_id and it["status"] in ("pending", "shortlisted")
        and not it["scheduled"] and not it["schedule_id"]]
    assert len(s_ideas) == 2
    response = plan.post("/api/planning/ideas/assign", json={
        "idea_ids": [it["id"] for it in s_ideas],
        "project_id": data["A"]["id"], "series_id": t_id,
        "expected_revisions": {it["id"]: it["revision"] for it in s_ideas},
    })
    assert response.status_code == 200, response.text
    assert response.json()["changed"] == 2

    s_view = plan.get(f"/api/planning/series/{s_id}").json()
    t_view = plan.get(f"/api/planning/series/{t_id}").json()
    assert s_view["available"] == 0 and s_view["gap"] == 5
    assert t_view["available"] == 3

    # 共享题只有一个对象：在甲下编辑，乙的同一范围读取立刻同步。
    moved = s_ideas[0]["id"]
    plan.put(f"/api/ideas/{moved}", json={"title": "共享改名"})
    assert any(it["id"] == moved and it["title"] == "共享改名"
               for it in plan.get("/api/ideas", params={
                   "scope": "account", "scope_id": data["jia"]["id"]}).json())

    # 移出栏目：T 可用回到 2
    response = plan.post("/api/planning/ideas/assign", json={
        "idea_ids": [moved], "project_id": data["A"]["id"], "series_id": None})
    assert response.status_code == 200
    assert plan.get(f"/api/planning/series/{t_id}").json()["available"] == 2


def test_cross_project_batch_is_rejected_atomically(plan):
    data = sample(plan)
    a_ids = [it["id"] for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()][:2]
    b_idea = next(it for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["B"]["id"]}).json())
    before = web.IDEAS_FILE.read_bytes()
    response = plan.post("/api/planning/ideas/assign", json={
        "idea_ids": a_ids + [b_idea["id"]],
        "project_id": data["A"]["id"], "series_id": data["S"]["id"]})
    assert response.status_code == 409
    assert "B" not in response.text and b_idea["title"] not in response.text
    assert web.IDEAS_FILE.read_bytes() == before
    # 栏目也不存在跨项目写入
    response = plan.post("/api/planning/ideas/assign", json={
        "idea_ids": a_ids, "project_id": data["A"]["id"], "series_id": data["U"]["id"]})
    assert response.status_code == 422


def test_old_revision_is_rejected_without_partial_write(plan):
    data = sample(plan)
    s_ideas = [it for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()
        if it["series_id"] == data["S"]["id"]][:2]
    plan.put(f"/api/ideas/{s_ideas[0]['id']}", json={"note": "先改一次"})
    stale = {it["id"]: it["revision"] for it in s_ideas}
    response = plan.post("/api/planning/ideas/assign", json={
        "idea_ids": [it["id"] for it in s_ideas], "project_id": data["A"]["id"],
        "series_id": data["T"]["id"], "expected_revisions": stale})
    assert response.status_code == 409
    assert plan.get(f"/api/planning/series/{data['T']['id']}").json()["available"] == 1

    response = plan.put(f"/api/ideas/{s_ideas[0]['id']}", json={
        "title": "旧版本", "expected_revision": stale[s_ideas[0]["id"]]})
    assert response.status_code == 409


# ---------------------------------------------------------------------------
# B08 / B09：来源去重与旧入口
# ---------------------------------------------------------------------------


def test_source_url_dedupes_per_project_and_hides_other_accounts(plan):
    data = sample(plan)
    url = "https://example.com/hot/1?ref=a"
    first = idea(plan, "A 热点", scope="project", scope_id=data["A"]["id"],
                 series_id=data["T"]["id"], source_url=url)
    again = idea(plan, "A 热点重复", scope="project", scope_id=data["A"]["id"],
                 series_id=data["S"]["id"], source_url=url)
    assert again["duplicate"] is True and again["id"] == first["id"]
    # 同一链接在 B 项目独立创建
    other = idea(plan, "B 热点", scope="project", scope_id=data["B"]["id"], source_url=url)
    assert other.get("duplicate") is not True and other["id"] != first["id"]
    # 乙看不到 T，重复命中只能得到通用冲突，且不泄露标题/ID
    conflict = plan.post("/api/ideas", json={
        "title": "乙也收藏", "source_url": url,
        "scope": "account", "scope_id": data["yi"]["id"]})
    assert conflict.status_code == 409
    assert first["title"] not in conflict.text and first["id"] not in conflict.text

    # 无上下文旧入口归入待整理，待整理内部独立去重
    legacy = idea(plan, "旧入口热点", source_url="https://example.com/legacy/9")
    assert legacy["project_id"] == ""
    dup = idea(plan, "旧入口重复", source_url="https://example.com/legacy/9")
    assert dup["duplicate"] is True and dup["id"] == legacy["id"]
    assert summary(plan, "all") == (3, 5, 1)   # 待整理不进入栏目储备


def test_legacy_edit_keeps_assignment_and_scheduled_leaves_reserve(plan):
    data = sample(plan)
    created = idea(plan, "旧接口新建的题", scope="project", scope_id=data["A"]["id"],
                   series_id=data["S"]["id"])
    before = plan.get(f"/api/planning/series/{data['S']['id']}").json()
    edited = plan.put(f"/api/ideas/{created['id']}", json={"title": "改名"}).json()
    assert edited["project_id"] == data["A"]["id"]
    assert edited["series_id"] == data["S"]["id"]
    assert edited["revision"] == created["revision"] + 1

    scheduled = plan.put(f"/api/ideas/{created['id']}", json={
        "scheduled": "2026-12-24", "schedule_id": "sch-9"}).json()
    after = plan.get(f"/api/planning/series/{data['S']['id']}").json()
    assert after["available"] == before["available"] - 1

    deleted = plan.delete(f"/api/ideas/{created['id']}")
    assert deleted.status_code == 200
    final = plan.get(f"/api/planning/series/{data['S']['id']}").json()
    assert all(it["id"] != created["id"] for it in final["ideas"])
    assert final["idea_count"] == before["idea_count"] - 1


# ---------------------------------------------------------------------------
# A06 / A07：账号移动
# ---------------------------------------------------------------------------


def test_move_account_preview_confirm_and_rejoin_loses_override(plan):
    data = sample(plan)
    s_id = data["S"]["id"]
    plan.patch(f"/api/planning/series/{s_id}", json={
        "overrides": {"account_id": data["yi"]["id"], "frequency": {"times": 1}}})
    preview = plan.post(f"/api/planning/accounts/{data['yi']['id']}/move",
                        json={"target": "new", "dry_run": True}).json()
    assert preview["source_project"]["id"] == data["A"]["id"]
    assert preview["series_without_members"] == []
    assert next(a for a in plan.get("/api/planning/accounts").json()
                if a["id"] == data["yi"]["id"])["project_id"] == data["A"]["id"]  # 预演零变更

    moved = plan.post(f"/api/planning/accounts/{data['yi']['id']}/move", json={
        "target": "new", "new_project_name": "乙 独立",
        "expected_account_revision": preview["account_revision"],
        "expected_planning_revision": preview["planning_revision"],
        "idempotency_key": "move-yi-1",
    })
    assert moved.status_code == 200, moved.text
    assert moved.json()["target_project_id"] != data["A"]["id"]
    # 原项目保留全部栏目与题
    a_ids = {it["id"] for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()}
    assert len(a_ids) == 9
    # 重新加入 A：只继承 all 栏目，旧频率覆盖不复活
    rejoin = plan.post(f"/api/planning/accounts/{data['yi']['id']}/move", json={
        "target": "existing", "project_id": data["A"]["id"]})
    assert rejoin.status_code == 200
    assert series_names(plan, "account", data["yi"]["id"]) == ["实测"]
    yi_view = next(it for it in plan.get("/api/planning/series", params={
        "scope": "account", "scope_id": data["yi"]["id"]}).json()["items"])
    assert yi_view["frequency"] == {"times": 2, "weeks": 1}


def test_moving_last_selected_member_requires_resolution(plan):
    data = sample(plan)
    t_id = data["T"]["id"]
    preview = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move",
                        json={"target": "new", "dry_run": True}).json()
    assert preview["requires_resolution"] is True
    assert preview["series_without_members"] == [{"id": t_id, "name": "图文技巧"}]

    blocked = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move", json={
        "target": "new", "expected_account_revision": preview["account_revision"],
        "expected_planning_revision": preview["planning_revision"]})
    assert blocked.status_code == 409
    assert "图文技巧" in blocked.text
    # 拒绝时整体零写入
    assert plan.get(f"/api/planning/series/{t_id}").json()["scope_mode"] == "selected"

    # 旧预演在数据变化后必须被拒绝
    plan.patch(f"/api/planning/series/{t_id}", json={"name": "图文技巧 2"})
    stale = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move", json={
        "target": "new", "expected_account_revision": preview["account_revision"],
        "expected_planning_revision": preview["planning_revision"], "resolve": "make_all"})
    assert stale.status_code == 409

    fresh = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move",
                      json={"target": "new", "dry_run": True}).json()
    resolved = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move", json={
        "target": "new", "expected_account_revision": fresh["account_revision"],
        "expected_planning_revision": fresh["planning_revision"], "resolve": "make_all"})
    assert resolved.status_code == 200, resolved.text
    assert plan.get(f"/api/planning/series/{t_id}").json()["scope_mode"] == "all"


def test_last_account_can_leave_leaving_project_and_content_intact(plan):
    data = sample(plan)
    # 先让 T 变成项目全部，再移走甲（唯一账号）。
    plan.patch(f"/api/planning/series/{data['T']['id']}", json={
        "scope_mode": "all", "account_ids": []})
    response = plan.post(f"/api/planning/accounts/{data['jia']['id']}/move",
                         json={"target": "new"})
    assert response.status_code == 200
    project_view = next(p for p in plan.get("/api/planning/projects").json()
                        if p["id"] == data["A"]["id"])
    remaining = [a["id"] for a in project_view["accounts"]]
    assert data["jia"]["id"] not in remaining
    assert plan.get("/api/planning/series", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()["match_count"] == 2
    assert len(plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()) == 9


# ---------------------------------------------------------------------------
# C01 / C02 / C03：AI 候选
# ---------------------------------------------------------------------------


def fake_ai(monkeypatch, payload, capture=None, raises=None):
    def runner(prompt, context):
        if capture is not None:
            capture.append((prompt, context))
        if raises is not None:
            raise raises
        return json.dumps(payload, ensure_ascii=False) if not isinstance(payload, str) else payload
    monkeypatch.setattr(planning_api, "_AI_RUNNER", runner)


def test_ai_series_context_is_scoped_and_writes_nothing(plan, monkeypatch):
    data = sample(plan)
    captured = []
    fake_ai(monkeypatch, [
        {"name": "工具实测 2", "positioning": "小工具", "audience": "效率党",
         "account_ids": [data["jia"]["id"]], "reason": "已有实测基础"},
    ], captured)
    before = web.IDEAS_FILE.read_bytes()
    response = plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "account", "scope_id": data["yi"]["id"],
        "count": 3, "direction": "效率工具"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["writes"] == 0 and len(body["candidates"]) == 1
    assert web.IDEAS_FILE.read_bytes() == before
    assert len(plan.get("/api/planning/series").json()["items"]) == 3   # 确认前零写入

    prompt, context = captured[0]
    # 乙的上下文里不能出现「图文技巧」、B 项目、待整理或甲的私有设置。
    assert "图文技巧" not in prompt
    assert "B 家居" not in prompt
    assert "待整理" not in prompt
    assert all(a["id"] == data["yi"]["id"] for a in context["accounts"])
    assert "小 R 的抖音" in json.dumps(context["account"], ensure_ascii=False)

    # 项目级规划只带账号名称/平台，不带单账号私有风格与受众。
    project_capture = []
    fake_ai(monkeypatch, [{"name": "A 新栏目", "account_ids": []}], project_capture)
    plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"], "count": 3})
    context = project_capture[0][1]
    assert "style" not in json.dumps(context, ensure_ascii=False)
    assert "audience" not in json.dumps(context.get("accounts", []), ensure_ascii=False)


def test_ai_idea_suggestions_filter_sources_and_mark_duplicates(plan, monkeypatch):
    data = sample(plan)
    fake_ai(monkeypatch, [
        {"title": "S1", "angle": "重复题", "reason": "r", "sources": []},
        {"title": "新角度", "angle": "a", "reason": "r",
         "sources": [{"title": "来源", "url": "https://example.com/s1"}]},
        {"title": "创意题", "angle": "a", "reason": "r",
         "sources": [{"title": "假来源", "url": "javascript:alert(1)"}]},
    ])
    response = plan.post("/api/planning/suggestions", json={
        "kind": "ideas", "scope": "project", "scope_id": data["A"]["id"],
        "series_id": data["S"]["id"], "count": 3})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["writes"] == 0 and len(body["candidates"]) == 3
    assert body["candidates"][0]["near_duplicate"] is True
    assert body["candidates"][1]["source_kind"] == "source"
    assert body["candidates"][2]["source_kind"] == "creative"
    assert body["candidates"][2]["source_url"] == ""

    # 确认写入：只写 2 条，重复提交由幂等键挡住。
    token = body["token"]
    chosen = body["candidates"][1:3]
    created = []
    for index, candidate in enumerate(chosen):
        response = plan.post("/api/ideas", json={
            "title": candidate["title"], "note": candidate["angle"],
            "source_url": candidate["source_url"],
            "status": "pending", "series_id": data["S"]["id"],
            "scope": "project", "scope_id": data["A"]["id"],
            "suggestion_token": token, "idempotency_key": f"ai-{index}",
        })
        assert response.status_code == 200, response.text
        created.append(response.json()["id"])
    again = plan.post("/api/ideas", json={
        "title": chosen[0]["title"], "series_id": data["S"]["id"],
        "scope": "project", "scope_id": data["A"]["id"],
        "suggestion_token": token, "idempotency_key": "ai-0"})
    assert again.json()["id"] == created[0]
    titles = [it["title"] for it in plan.get("/api/ideas", params={
        "scope": "project", "scope_id": data["A"]["id"]}).json()]
    assert titles.count(chosen[0]["title"]) == 1

    # 过期候选不可写入
    planning_api._write({**planning_api.read_planning(), "suggestions": {
        token: {**planning_api.read_planning()["suggestions"][token], "at": int(time.time()) - 10000}}})
    expired = plan.post("/api/ideas", json={
        "title": "过期候选", "series_id": data["S"]["id"],
        "scope": "project", "scope_id": data["A"]["id"], "suggestion_token": token})
    assert expired.status_code == 410


def test_ai_failures_are_explicit_and_never_fake_results(plan, monkeypatch):
    data = sample(plan)
    # 未配置
    response = plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"], "count": 3})
    assert response.status_code == 503

    fake_ai(monkeypatch, [], raises=TimeoutError("slow"))
    assert plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"],
        "count": 3}).status_code == 504

    fake_ai(monkeypatch, "")
    assert plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"],
        "count": 3}).status_code == 502

    fake_ai(monkeypatch, "这不是 JSON")
    assert plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"],
        "count": 3}).status_code == 502

    fake_ai(monkeypatch, [{"title": "无名字"}])
    assert plan.post("/api/planning/suggestions", json={
        "kind": "series", "scope": "project", "scope_id": data["A"]["id"],
        "count": 3}).status_code == 502

    # 参数越界
    fake_ai(monkeypatch, [{"name": "x"}])
    for count in (0, 21, True):
        assert plan.post("/api/planning/suggestions", json={
            "kind": "series", "scope": "project", "scope_id": data["A"]["id"],
            "count": count}).status_code == 422
    # 没有产生任何栏目
    assert len(plan.get("/api/planning/series").json()["items"]) == 3


# ---------------------------------------------------------------------------
# D01 / D02 / D03：迁移与数据边界
# ---------------------------------------------------------------------------


def legacy_ideas(path):
    path.write_text(json.dumps([
        {"id": "old-1", "title": "旧题甲", "status": "pending", "position": 3,
         "source": "微博热搜", "source_url": "https://example.com/old", "created": 100,
         "updated": 200, "scheduled": "2026-12-30", "schedule_id": "sch-old"},
        {"id": "old-2", "title": "旧题乙", "status": "used", "position": 9,
         "created": 101, "updated": 201},
    ], ensure_ascii=False), encoding="utf-8")


def test_migration_preview_apply_twice_and_rollback(plan, tmp_path):
    path = tmp_path / "legacy_ideas.json"
    legacy_ideas(path)
    original = path.read_bytes()
    preview = planning_api.migration_preview(path)
    assert preview["count"] == 2
    assert path.read_bytes() == original          # 预演不改源

    first = planning_api.migration_apply(path)
    assert first["applied"] == 2
    second = planning_api.migration_apply(path)
    assert second["applied"] == 0 and second["idempotent"] is True

    stored = json.loads(path.read_text(encoding="utf-8"))
    assert [it["id"] for it in stored] == ["old-1", "old-2"]
    assert stored[0]["position"] == 3 and stored[0]["source"] == "微博热搜"
    assert stored[0]["scheduled"] == "2026-12-30"
    assert stored[0]["project_id"] == "" and stored[0]["series_id"] == ""

    rolled = planning_api.migration_rollback(path)
    assert rolled["restored"] == 2 and rolled["conflicts"] == []
    restored = json.loads(path.read_text(encoding="utf-8"))
    assert "project_id" not in restored[0] and "revision" not in restored[0]
    assert restored[0]["schedule_id"] == "sch-old"


def test_migration_rollback_reports_conflicts_and_keeps_edits(plan, tmp_path):
    path = tmp_path / "legacy_ideas.json"
    legacy_ideas(path)
    planning_api.migration_apply(path)
    # 迁移后用户编辑了 old-2：回滚必须保留它并报告冲突。
    stored = json.loads(path.read_text(encoding="utf-8"))
    stored[1]["project_id"] = "p_claimed"
    stored[1]["revision"] = 5
    path.write_text(json.dumps(stored, ensure_ascii=False), encoding="utf-8")
    result = planning_api.migration_rollback(path)
    assert result["restored"] == 1
    assert [c["id"] for c in result["conflicts"]] == ["old-2"]
    after = json.loads(path.read_text(encoding="utf-8"))
    assert after[1]["project_id"] == "p_claimed"


def test_crash_during_write_leaves_previous_file_intact(plan, monkeypatch, tmp_path):
    """写入中途失败（模拟进程崩溃）后，磁盘上仍是上一份完整数据。"""
    data = plan.post("/api/planning/projects", json={"name": "A"}).json()
    before = planning_api._file().read_text(encoding="utf-8")

    original_replace = planning_api.Path.replace

    def boom(self, target):
        raise OSError("simulated crash")

    monkeypatch.setattr(planning_api.Path, "replace", boom)
    with pytest.raises(OSError):
        plan.post("/api/planning/projects", json={"name": "B"})
    monkeypatch.setattr(planning_api.Path, "replace", original_replace)
    assert planning_api._file().read_text(encoding="utf-8") == before
    assert [p["name"] for p in plan.get("/api/planning/projects").json()] == ["A"]


def test_user_content_and_legacy_ids_are_untouched(plan):
    """迁移/规划只写归属字段，不动正文、来源、排期与 ID。"""
    data = sample(plan)
    before = {it["id"]: it for it in web._read_ideas()}
    # 触发一次规划写入与一条选题归属移动
    target = next(it for it in before.values() if it["title"] == "自由题")
    plan.post("/api/planning/ideas/assign", json={
        "idea_ids": [target["id"]], "project_id": data["A"]["id"],
        "series_id": data["S"]["id"]})
    after = {it["id"]: it for it in web._read_ideas()}
    for iid, old in before.items():
        new = after[iid]
        for key in ("title", "note", "source", "source_url", "status", "created",
                    "position", "scheduled", "schedule_id"):
            assert new[key] == old[key], f"{iid} 的 {key} 被改动"
    assert set(before) == set(after)
