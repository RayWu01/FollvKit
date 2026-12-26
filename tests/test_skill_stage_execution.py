"""RI-017 二期测试：按创作环节发现 Skill、稿件上下文执行、skillRuns 落盘与无 Agent 降级。"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from follvkit import content_skills
from follvkit.content_workspace import ContentStore


def _install_managed_skill(
    skills_dir: Path,
    name: str,
    *,
    description: str,
    layer: str = "produce",
    tags: list[str] | None = None,
    enabled: bool = True,
    origin: str = "imported",
    body: str = "请按本技能规范处理用户输入。",
) -> Path:
    skill_dir = skills_dir / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    tags_line = f"tags: [{', '.join(tags)}]\n" if tags else ""
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\nlayer: {layer}\n{tags_line}---\n\n# {name}\n\n{body}\n",
        encoding="utf-8",
    )
    manifest_path = skills_dir / "installed.json"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = {"version": 1, "installed": {}}
    manifest["installed"][name] = {
        "name": name,
        "origin": origin,
        "enabled": enabled,
        "layer": layer,
        "description": description,
        "tags": tags or [],
        "source": {"type": "local", "value": f"local://{name}"},
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return skill_dir


def test_discover_stage_skills_builtin_and_managed(tmp_path, monkeypatch):
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))

    _install_managed_skill(
        managed_dir,
        "custom-xhs-polisher",
        description="自定义小红书去AI味润色技能",
        layer="produce",
        tags=["polish", "润色"],
        enabled=True,
    )
    _install_managed_skill(
        managed_dir,
        "custom-ad-compliance",
        description="自定义广告法违禁词合规审核技能",
        layer="publish",
        tags=["compliance", "合规"],
        enabled=True,
        origin="generated",
    )
    _install_managed_skill(
        managed_dir,
        "disabled-helper",
        description="已停用的润色技能",
        layer="produce",
        tags=["polish"],
        enabled=False,
    )

    all_payload = content_skills.list_stage_skills_payload("all")
    all_names = {item["name"] for item in all_payload["items"]}
    assert "text-polisher" in all_names
    assert "skill-compliance-review" in all_names
    assert "custom-xhs-polisher" in all_names
    assert "custom-ad-compliance" in all_names
    assert "disabled-helper" not in all_names

    polish_items = content_skills.discover_stage_skills("polish")
    polish_names = [item["name"] for item in polish_items]
    assert polish_items[0]["name"] == "text-polisher"
    assert polish_items[0]["isDefault"] is True
    assert "custom-xhs-polisher" in polish_names
    assert "disabled-helper" not in polish_names

    compliance_items = content_skills.discover_stage_skills("compliance")
    compliance_names = [item["name"] for item in compliance_items]
    assert compliance_items[0]["name"] == "skill-compliance-review"
    assert compliance_items[0]["isDefault"] is True
    assert "custom-ad-compliance" in compliance_names
    assert "skill-topic-evaluator" not in compliance_names

    # 按关键词搜索受管 Skill
    searched = content_skills.discover_stage_skills("all", query="广告法")
    assert [item["name"] for item in searched] == ["custom-ad-compliance"]


def test_discover_stage_rejects_invalid_stage(tmp_path, monkeypatch):
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(tmp_path / "empty"))
    with pytest.raises(content_skills.ContentSkillError) as exc_info:
        content_skills.discover_stage_skills("unknown-stage")
    assert exc_info.value.status_code == 400


def test_execute_content_skill_requires_confirmation(tmp_path, monkeypatch):
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(tmp_path / "empty"))
    with pytest.raises(content_skills.ContentSkillError) as exc_info:
        content_skills.execute_content_skill(
            skill_name="text-polisher",
            title="测试标题",
            body="测试正文",
            confirm_ai=False,
        )
    assert exc_info.value.code == "confirmation_required"


def test_execute_content_skill_with_agent_writes_skill_runs(tmp_path, monkeypatch):
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    _install_managed_skill(
        managed_dir,
        "my-polish-skill",
        description="受管润色技能",
        tags=["polish"],
        body="保留核心观点，删除空话并给出改写稿。",
    )

    personas_dir = tmp_path / "profiles"
    personas_dir.mkdir()
    (personas_dir / "calm-writer.md").write_text("语气克制、少感叹号、重真实细节。", encoding="utf-8")

    store = ContentStore(tmp_path / "outputs")
    draft = store.create()
    saved = store.save(draft["id"], {
        **draft,
        "title": "冬日效率工具复盘",
        "body": "这篇文章讲三个真正省时间的习惯。",
        "tags": "效率,复盘",
        "platforms": ["xiaohongshu"],
    })

    captured: dict = {}

    def fake_runner(prompt: str, usage_context: dict | None = None) -> str:
        captured["prompt"] = prompt
        captured["usage_context"] = usage_context
        return "## 润色建议\n去掉泛泛开头，直接切入场景。\n\n## 改写正文\n真正省时间的三个习惯，都是从删掉工具开始的。"

    res = content_skills.execute_content_skill(
        skill_name="my-polish-skill",
        content_id=saved["id"],
        spec_id="xiaohongshu/image",
        stage="polish",
        title=saved["title"],
        body=saved["body"],
        tags=saved["tags"],
        platform="xiaohongshu",
        persona="calm-writer",
        extra_instruction="控制在 200 字以内",
        confirm_ai=True,
        personas_dir=personas_dir,
        content_store=store,
        agent_runner=fake_runner,
        agent_info=lambda: {"available": True, "runtime": "codex", "model": "mock-model"},
    )

    assert res["ok"] is True
    assert res["status"] == "succeeded"
    assert res["degraded"] is False
    assert "冬日效率工具复盘" in captured["prompt"]
    assert "语气克制" in captured["prompt"]
    assert "控制在 200 字以内" in captured["prompt"]
    assert captured["usage_context"]["source_id"] == "my-polish-skill"
    assert len(res["result"]["sections"]) == 2
    assert res["result"]["sourceSkill"]["name"] == "my-polish-skill"

    reloaded = store.get(saved["id"])
    assert len(reloaded["skillRuns"]) == 1
    run = reloaded["skillRuns"][0]
    assert run["skill"] == "my-polish-skill"
    assert run["status"] == "succeeded"
    assert run["stage"] == "polish"
    assert "润色建议" in run["output"]
    assert run["result"]["sections"][0]["title"] == "润色建议"


def test_execute_compliance_degrades_explicitly_without_agent(tmp_path, monkeypatch):
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(tmp_path / "empty"))
    store = ContentStore(tmp_path / "outputs")
    draft = store.create()
    saved = store.save(draft["id"], {
        **draft,
        "title": "全网第一护肤精华",
        "body": "100% 根治敏感肌，私信领优惠并加微信进群。",
        "tags": "护肤",
        "platforms": ["xiaohongshu"],
    })

    res = content_skills.execute_content_skill(
        skill_name="skill-compliance-review",
        content_id=saved["id"],
        spec_id="xiaohongshu/image",
        stage="compliance",
        title=saved["title"],
        body=saved["body"],
        tags=saved["tags"],
        platform="xiaohongshu",
        confirm_ai=True,
        content_store=store,
        agent_runner=None,
        agent_info=lambda: {"available": False, "runtime": "api", "note": "当前是 API 直连模式"},
    )

    assert res["ok"] is False
    assert res["status"] == "degraded"
    assert res["degraded"] is True
    assert "降级" in res["degradedReason"]
    assert res["result"]["fallbackNotice"]
    assert "第一" in res["result"]["markdown"]
    assert "100%" in res["result"]["markdown"]
    assert "加微信" in res["result"]["markdown"]

    reloaded = store.get(saved["id"])
    assert len(reloaded["skillRuns"]) == 1
    assert reloaded["skillRuns"][0]["status"] == "degraded"
    assert reloaded["skillRuns"][0]["degraded"] is True


def test_execute_non_compliance_degrades_explicitly_without_agent(tmp_path, monkeypatch):
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(tmp_path / "empty"))
    store = ContentStore(tmp_path / "outputs")
    draft = store.create()
    saved = store.save(draft["id"], {**draft, "title": "测试", "body": "内容"})

    res = content_skills.execute_content_skill(
        skill_name="text-polisher",
        content_id=saved["id"],
        stage="polish",
        title=saved["title"],
        body=saved["body"],
        confirm_ai=True,
        content_store=store,
        agent_runner=None,
        agent_info=lambda: {"available": False, "runtime": "未配置", "note": "未安装 Agent"},
    )

    assert res["ok"] is False
    assert res["status"] == "degraded"
    assert res["degraded"] is True
    assert "Agent" in res["degradedReason"]
    assert store.get(saved["id"])["skillRuns"][0]["status"] == "degraded"


def test_api_skills_for_stage_and_run_endpoints(tmp_path, monkeypatch):
    import web.app as web_app

    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    _install_managed_skill(
        managed_dir,
        "api-test-title-skill",
        description="API 测试标题钩子技能",
        tags=["title", "hook"],
    )
    outputs_dir = tmp_path / "outputs"
    outputs_dir.mkdir()
    profiles_dir = tmp_path / "profiles"
    profiles_dir.mkdir()

    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    monkeypatch.setattr(web_app, "OUTPUTS_DIR", outputs_dir)
    monkeypatch.setattr(web_app, "PROFILES_DIR", profiles_dir)
    monkeypatch.setattr(
        web_app,
        "_studio_agent_info",
        lambda: {"available": True, "runtime": "codex", "model": "test-model", "note": "ok"},
    )
    monkeypatch.setattr(
        web_app,
        "_studio_agent_runner",
        lambda prompt, session_id=None, usage_context=None: "## 备选标题\n1. 为什么你总在加班？\n2. 三个让效率翻倍的反直觉习惯",
    )

    client = TestClient(
        web_app.app,
        base_url="http://localhost:7860",
        headers={"Origin": "http://localhost:7860"},
    )

    stage_resp = client.get("/api/skills/for-stage", params={"stage": "title"})
    assert stage_resp.status_code == 200
    stage_data = stage_resp.json()
    names = [item["name"] for item in stage_data["items"]]
    assert "skill-hook-generator" in names
    assert "api-test-title-skill" in names
    assert stage_data["agent"]["available"] is True

    created = client.post("/api/contents").json()
    saved = client.put(f"/api/contents/{created['id']}", json={
        **created,
        "title": "原始标题",
        "body": "原始正文内容",
        "platforms": ["xiaohongshu"],
    }).json()

    run_resp = client.post(
        f"/api/contents/{saved['id']}/run-skill",
        json={
            "skill_name": "api-test-title-skill",
            "stage": "title",
            "title": saved["title"],
            "body": saved["body"],
            "platform": "xiaohongshu",
            "confirm_ai": True,
        },
    )
    assert run_resp.status_code == 200
    run_data = run_resp.json()
    assert run_data["ok"] is True
    assert run_data["status"] == "succeeded"
    assert run_data["run"]["skill"] == "api-test-title-skill"
    assert run_data["doc"]["skillRuns"][0]["id"] == run_data["run"]["id"]

    # confirm_ai=False 必须被拒绝
    denied = client.post(
        "/api/skills/run",
        json={"skill_name": "api-test-title-skill", "confirm_ai": False},
    )
    assert denied.status_code == 400


def test_api_skill_detail_includes_body_and_attachment_files(tmp_path, monkeypatch):
    import web.app as web_app

    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    skill_dir = _install_managed_skill(
        managed_dir,
        "detail-check-skill",
        description="带脚本与参考规则的受管技能",
        tags=["compliance"],
        body="## 执行步骤\n1. 读取规则\n2. 运行脚本检查",
    )
    (skill_dir / "scripts").mkdir()
    (skill_dir / "scripts" / "check.py").write_text("print('ok')\n", encoding="utf-8")
    (skill_dir / "references").mkdir()
    (skill_dir / "references" / "rules.md").write_text("# 规则\n", encoding="utf-8")

    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    client = TestClient(web_app.app, base_url="http://localhost:7860")

    managed_resp = client.get("/api/skill/detail-check-skill")
    assert managed_resp.status_code == 200
    managed_data = managed_resp.json()
    assert "执行步骤" in managed_data["body"]
    files = managed_data["files"]
    assert {"path": "scripts/check.py", "category": "script"} in files
    assert {"path": "references/rules.md", "category": "reference"} in files

    builtin_resp = client.get("/api/skill/skill-compliance-review")
    assert builtin_resp.status_code == 200
    builtin_data = builtin_resp.json()
    assert builtin_data["body"].strip()
    builtin_paths = {item["path"] for item in builtin_data["files"]}
    assert any(path.startswith("tools/") for path in builtin_paths)
    assert any(path.startswith("references/") for path in builtin_paths)
