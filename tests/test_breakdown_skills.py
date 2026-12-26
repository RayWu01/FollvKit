"""RI-022 爆款拆解 Skill 化：Skill 发现、两阶段执行与通用结果契约测试。

覆盖：
1. 内置默认 skill-viral-breakdown 注册与发现，及 GET /api/breakdown-studio/skills；
2. 同步扫描 RI-017 受管目录（FOLLVKIT_SKILLS_DIR）中带 breakdown / viral-breakdown 标记的已启用 Skill，
   过滤未启用 / 非拆解 / 孤儿目录，且不误读相邻 frontmatter 字段；
3. 默认 Skill 在无 Agent 时明确降级到本地规则并带 fallbackNotice；
4. 结构不同的外部/mock 拆解 Skill（纯 Markdown 任意分节 + 自定义结构 JSON + extras.ideas/sources）
   的通用归一、运行、一键送选题库、导出 Markdown 与重试；
5. 旧历史运行（output='{}'）向后兼容，仍返回完整通用 result。
"""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "web")]

from follvkit.breakdown_studio import result as result_mod, skills as skills_mod
from follvkit.breakdown_studio.service import StudioService
from follvkit.breakdown_studio.store import StudioStoreError

SAMPLE = (
    "【为什么我把早餐换成了豆浆油条 - 阿满观察 | 小红书】\n"
    "复制本条信息，打开【小红书】App查看精彩内容！"
)
BODY = (
    "我以前以为早起喝黑咖啡才算自律。\n\n"
    "结果坚持两周胃疼，后来换成热豆浆加全麦馒头，整个上午精力稳了一倍。\n\n"
    "你们早上一般吃什么？评论区聊聊。"
)


def _install_managed_skill(
    managed_root: Path,
    name: str,
    *,
    description: str = "自定义爆款拆解 Skill",
    tags: list[str] | None = None,
    enabled: bool = True,
    origin: str = "imported",
    skill_md_extra: str = "",
    meta_md: str = "",
    register_manifest: bool = True,
) -> Path:
    skill_dir = managed_root / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    fm_lines = [
        "---",
        f"name: {name}",
        f"description: {description}",
        "layer: discover",
    ]
    if skill_md_extra:
        fm_lines.append(skill_md_extra.strip())
    fm_lines.extend([
        "---",
        "",
        f"# {name}",
        "",
        "按自定义视角输出拆解结果。",
    ])
    (skill_dir / "SKILL.md").write_text("\n".join(fm_lines) + "\n", encoding="utf-8")
    if meta_md:
        (skill_dir / "FollvKit-META.md").write_text(meta_md, encoding="utf-8")

    if register_manifest:
        manifest_path = managed_root / "installed.json"
        if manifest_path.is_file():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        else:
            manifest = {"version": 1, "installed": {}}
        entry = {
            "name": name,
            "origin": origin,
            "source": {"type": "path", "value": str(skill_dir)},
            "version": "1.0.0",
            "license": "MIT",
            "installedAt": "2026-12-25T00:00:00Z",
            "enabled": enabled,
            "layer": "discover",
            "description": description,
            "draft": origin == "generated",
        }
        if tags is not None:
            entry["tags"] = tags
        manifest["installed"][name] = entry
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return skill_dir


@pytest.fixture
def isolated_skills_dir(tmp_path, monkeypatch):
    managed = tmp_path / "managed_skills"
    managed.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed))
    monkeypatch.setenv("FOLLVKIT_SKILLS_BACKUP_DIR", str(tmp_path / "skills_backup"))
    return managed


def _make_service(tmp_path: Path, *, agent_runner=None, agent_info=None) -> tuple[StudioService, list[dict]]:
    ideas: list[dict] = []
    lock = threading.RLock()
    personas_dir = tmp_path / "profiles"
    personas_dir.mkdir(parents=True, exist_ok=True)

    def write(items: list[dict]) -> None:
        ideas[:] = items

    svc = StudioService(
        root=tmp_path / "studio",
        ideas_read=lambda: list(ideas),
        ideas_write=write,
        ideas_lock=lock,
        personas_dir=personas_dir,
        agent_runner=agent_runner,
        agent_info=agent_info,
        synchronous=True,
    )
    return svc, ideas


def _seed_work_with_body(svc: StudioService) -> str:
    work_id = svc.create_work({"input": SAMPLE})["work"]["id"]
    svc.add_manual(work_id, {"kind": "body", "text": BODY})
    return work_id


# ---- 1. Skill 发现（内置 + 受管目录） -------------------------------------

def test_discover_builtin_default_and_managed_breakdown_skills(isolated_skills_dir):
    # 默认只含内置 skill-viral-breakdown
    initial = skills_mod.discover_breakdown_skills(ROOT)
    assert [s["name"] for s in initial] == ["skill-viral-breakdown"]
    default = initial[0]
    assert default["isDefault"] is True
    assert default["displayName"] == "爆款拆解"
    assert default["requiresAgent"] is False
    assert {"breakdown", "viral-breakdown"}.issubset(set(default["tags"]))

    # 受管目录：1) manifest tags 标记；2) SKILL.md metadata.tags 块标记；3) FollvKit-META.md 标记
    _install_managed_skill(
        isolated_skills_dir, "custom-emotion-lab",
        description="按情绪曲线与节奏拆解短视频",
        tags=["viral-breakdown"], enabled=True,
    )
    _install_managed_skill(
        isolated_skills_dir, "hook-radar-md",
        description="只拆前 3 秒钩子并输出 Markdown",
        skill_md_extra="metadata:\n  tags:\n    - breakdown\n  other: not-a-tag",
        enabled=True,
    )
    _install_managed_skill(
        isolated_skills_dir, "meta-tagged-skill",
        description="通过 FollvKit-META.md 标注的拆解技能",
        meta_md="# Meta\n\n- tags: `viral-breakdown`\n",
        enabled=True,
    )
    # 应被忽略：未启用 / 无标记 / 孤儿目录 / 相邻字段非标签
    _install_managed_skill(
        isolated_skills_dir, "disabled-breakdown",
        description="停用的拆解技能",
        tags=["breakdown"], enabled=False,
    )
    _install_managed_skill(
        isolated_skills_dir, "ordinary-copywriter",
        description="普通文案技能，虽然简介里提到了爆款拆解但不带能力标签",
        skill_md_extra="metadata:\n  tags:\n    - copywriting\n  note: breakdown-should-not-leak",
        enabled=True,
    )
    _install_managed_skill(
        isolated_skills_dir, "orphan-breakdown",
        description="未在清单登记的孤儿目录",
        meta_md="- tags: `breakdown`\n",
        register_manifest=False,
    )

    found = skills_mod.discover_breakdown_skills(ROOT)
    names = [item["name"] for item in found]
    assert names[0] == "skill-viral-breakdown"
    assert set(names) == {
        "skill-viral-breakdown",
        "custom-emotion-lab",
        "hook-radar-md",
        "meta-tagged-skill",
    }
    for ext in found[1:]:
        assert ext["origin"] == "imported"
        assert ext["isDefault"] is False
        assert ext["requiresAgent"] is True
        assert ext["supportedEngines"] == ["agent"]
    # 验证 adjacent YAML 字段未误混入 tags
    hook_radar = next(item for item in found if item["name"] == "hook-radar-md")
    assert "not-a-tag" not in hook_radar["tags"]


def test_api_lists_breakdown_skills(isolated_skills_dir, monkeypatch, tmp_path):
    _install_managed_skill(
        isolated_skills_dir, "ext-rhythm-analyzer",
        description="节奏与反转拆解",
        tags=["breakdown"], enabled=True,
    )
    import app as web_app

    svc, _ = _make_service(tmp_path)
    monkeypatch.setattr(web_app, "_studio_service", lambda: svc)
    local = "http://localhost:7860"
    with TestClient(web_app.app, base_url=local, headers={"Origin": local}) as client:
        resp = client.get("/api/breakdown-studio/skills")
        assert resp.status_code == 200
        payload = resp.json()
    assert payload["total"] == 2
    assert payload["defaultId"] == "skill-viral-breakdown"
    assert [item["name"] for item in payload["items"]] == [
        "skill-viral-breakdown",
        "ext-rhythm-analyzer",
    ]


# ---- 2. 默认 Skill 降级与通用结果契约 -------------------------------------

def test_default_skill_local_degradation_returns_generic_result_and_notice(
    isolated_skills_dir, tmp_path
):
    svc, ideas = _make_service(
        tmp_path,
        agent_runner=None,
        agent_info=lambda: {"available": False, "runtime": "none", "model": ""},
    )
    work_id = _seed_work_with_body(svc)

    preview = svc.preview(work_id, {"planId": "system-quick", "skill": "skill-viral-breakdown"})
    assert preview["skill"]["name"] == "skill-viral-breakdown"
    assert preview["executionMode"] == "dimensions"
    assert preview["estimate"]["callsModel"] is False
    assert preview["estimate"]["totalTokens"] == 0

    run = svc.create_run(work_id, {
        "planId": "system-quick",
        "skill": "skill-viral-breakdown",
        "settings": {"engine": "local"},
    })
    assert run["run"]["status"] == "success"
    assert run["skill"]["name"] == "skill-viral-breakdown"

    generic = run["result"]
    assert generic["version"] == result_mod.RESULT_VERSION
    assert generic["available"] is True
    assert generic["sourceSkill"]["name"] == "skill-viral-breakdown"
    assert len(generic["sections"]) >= 4
    assert generic["markdown"]
    assert "降级" in generic.get("fallbackNotice", "")
    assert isinstance(generic["extras"]["sources"], list)
    assert isinstance(generic["extras"]["ideas"], list)

    # 若生成了可复用选题，支持一键送选题库
    if generic["extras"]["ideas"]:
        first = generic["extras"]["ideas"][0]
        exported = svc.export_card_idea(run["run"]["id"], {"idea_id": first["id"]})
        assert exported["status"] == "delivered"
        assert len(ideas) == 1


# ---- 3. 外部/mock 拆解 Skill：纯 Markdown 与自定义结构 JSON ---------------

def test_external_skill_markdown_output_normalized_and_exported(isolated_skills_dir, tmp_path):
    _install_managed_skill(
        isolated_skills_dir, "md-rhythm-skill",
        description="按情绪曲线与镜头节奏输出 Markdown",
        tags=["viral-breakdown"], enabled=True,
    )
    markdown_output = (
        "# 早餐反转叙事拆解\n\n"
        "## 情绪曲线\n\n"
        "- **开场反差**：先立「自律人设」再打破\n"
        "- **痛点共鸣**：胃疼细节建立可信度\n\n"
        "## 镜头节奏\n\n"
        "1. 0-3s：咖啡特写配反问标题\n"
        "2. 3-10s：换成豆浆油条的对比画面\n\n"
        "## 改编脚本骨架\n\n"
        "> 我以前以为【常见自律误区】，结果【真实反噬】，换成【低门槛替代】后效果翻倍。\n"
    )
    captured_prompts: list[str] = []

    def fake_agent(prompt: str, **_kwargs) -> str:
        captured_prompts.append(prompt)
        return markdown_output

    svc, _ = _make_service(
        tmp_path,
        agent_runner=fake_agent,
        agent_info=lambda: {"available": True, "runtime": "mock", "model": "mock-model-1"},
    )
    work_id = _seed_work_with_body(svc)

    preview = svc.preview(work_id, {
        "skill": "md-rhythm-skill",
        "settings": {"engine": "agent"},
    })
    assert preview["executionMode"] == "skill"
    assert preview["canRun"] is True
    assert preview["estimate"]["callsModel"] is True
    assert preview["estimate"]["totalTokens"] > 0

    run = svc.create_run(work_id, {
        "skill": "md-rhythm-skill",
        "settings": {"engine": "agent"},
        "authorizeExternal": True,
    })
    assert run["run"]["status"] == "success"
    assert run["run"]["executionMode"] == "skill"
    assert run["skill"]["name"] == "md-rhythm-skill"
    assert len(captured_prompts) == 1
    assert "md-rhythm-skill" in captured_prompts[0]

    generic = run["result"]
    assert generic["rawFormat"] == "markdown"
    assert generic["title"] == "早餐反转叙事拆解"
    assert [sec["title"] for sec in generic["sections"]] == [
        "情绪曲线",
        "镜头节奏",
        "改编脚本骨架",
    ]
    assert "开场反差" in generic["sections"][0]["markdown"]
    assert "低门槛替代" in generic["sections"][2]["markdown"]

    report = svc.export_markdown(work_id, run["run"]["id"])
    assert "md-rhythm-skill" in report["markdown"]
    assert "## 情绪曲线" in report["markdown"]
    assert "## 改编脚本骨架" in report["markdown"]

    # 重试外部 Skill 运行
    retried = svc.retry_run(run["run"]["id"], {})
    assert retried["run"]["status"] == "success"
    assert retried["result"]["sections"][0]["title"] == "情绪曲线"


def test_external_skill_custom_json_structure_and_idea_export(isolated_skills_dir, tmp_path):
    _install_managed_skill(
        isolated_skills_dir, "json-matrix-skill",
        description="返回自定义 JSON 结构的爆款拆解 Skill",
        tags=["breakdown"], enabled=True,
    )
    custom_json = json.dumps({
        "summary": "用「伪自律反噬 + 低成本替代」制造评论区共鸣。",
        "hook_analysis": {
            "opening_type": "反常识自嘲",
            "trigger": "黑咖啡胃疼 vs 热豆浆精力稳",
        },
        "pacing_blocks": [
            {"title": "前 3 秒钩子", "topic": "认知冲突", "detail": "先承认误区降低防备"},
            {"title": "结尾互动", "topic": "开放提问", "detail": "问早餐吃什么拉评论"},
        ],
        "ideas": [
            {
                "title": "坚持早起一个月反而更累？3 个伪自律习惯避坑",
                "angle": "延续「伪自律反噬」情绪模板，迁移到作息赛道",
                "audience": "都市打工人",
                "risk": "避免医疗绝对化表述",
                "sourceQuote": "我以前以为早起喝黑咖啡才算自律。",
            }
        ],
        "sources": [
            {"materialId": "m-body", "quote": "结果坚持两周胃疼，后来换成热豆浆加全麦馒头", "source": "正文"}
        ],
    }, ensure_ascii=False)

    svc, ideas = _make_service(
        tmp_path,
        agent_runner=lambda _p, **_k: f"```json\n{custom_json}\n```",
        agent_info=lambda: {"available": True, "runtime": "mock", "model": "mock-model-2"},
    )
    work_id = _seed_work_with_body(svc)

    run = svc.create_run(work_id, {
        "skill": "json-matrix-skill",
        "settings": {"engine": "agent"},
        "authorizeExternal": True,
    })
    assert run["run"]["status"] == "success"
    generic = run["result"]
    assert generic["rawFormat"] == "json"
    assert generic["summary"] == "用「伪自律反噬 + 低成本替代」制造评论区共鸣。"
    section_ids = [sec["id"] for sec in generic["sections"]]
    assert "hook_analysis" in section_ids
    assert "pacing_blocks" in section_ids
    # 验证同级字段 topic 未被误删
    pacing_sec = next(sec for sec in generic["sections"] if sec["id"] == "pacing_blocks")
    assert "认知冲突" in pacing_sec["markdown"]

    assert len(generic["extras"]["ideas"]) == 1
    assert len(generic["extras"]["sources"]) == 1
    idea = generic["extras"]["ideas"][0]

    # 一键送入选题库（含幂等验证）
    exp1 = svc.export_card_idea(run["run"]["id"], {"idea_id": idea["id"], "title": idea["title"]})
    assert exp1["status"] == "delivered"
    assert exp1["already"] is False
    assert len(ideas) == 1
    assert "伪自律习惯避坑" in ideas[0]["title"]

    exp2 = svc.export_card_idea(run["run"]["id"], {"idea_id": idea["id"], "title": idea["title"]})
    assert exp2["already"] is True
    assert len(ideas) == 1


# ---- 4. 无 Agent 降级与旧历史兼容 -----------------------------------------

def test_external_skill_without_agent_gives_clear_degradation_error(isolated_skills_dir, tmp_path):
    _install_managed_skill(
        isolated_skills_dir, "agent-only-breakdown",
        description="需要 Agent 的外部拆解 Skill",
        tags=["breakdown"], enabled=True,
    )
    svc, _ = _make_service(
        tmp_path,
        agent_runner=None,
        agent_info=lambda: {"available": False, "runtime": "none", "model": ""},
    )
    work_id = _seed_work_with_body(svc)

    with pytest.raises(StudioStoreError, match="本地规则"):
        svc.create_run(work_id, {
            "skill": "agent-only-breakdown",
            "settings": {"engine": "local"},
        })

    with pytest.raises(StudioStoreError, match="Agent 运行时"):
        svc.create_run(work_id, {
            "skill": "agent-only-breakdown",
            "settings": {"engine": "agent"},
            "authorizeExternal": True,
        })


def test_legacy_run_without_output_column_still_builds_generic_result(isolated_skills_dir, tmp_path):
    svc, _ = _make_service(tmp_path)
    work_id = _seed_work_with_body(svc)
    run = svc.create_run(work_id, {"planId": "system-quick", "settings": {"engine": "local"}})
    run_id = run["run"]["id"]

    # 模拟旧库记录：清空 runs.output 字段
    svc.store.update_run(run_id, {"output": {}})
    detail = svc.run_detail(run_id)
    assert detail["result"]["available"] is True
    assert detail["result"]["kind"] == "default"
    assert len(detail["result"]["sections"]) >= 4
    assert detail["result"]["markdown"]


def test_web_app_breakdown_skills_consistent_with_skill_library(isolated_skills_dir, monkeypatch, tmp_path):
    """默认状态下 /api/breakdown-studio/skills 与 /api/skills 对内置爆款拆解状态保持一致。"""
    import app as web_app

    monkeypatch.setenv("FOLLVKIT_BREAKDOWN_STUDIO_DIR", str(tmp_path / "studio"))
    web_app._studio_reset()
    try:
        local = "http://localhost:7860"
        with TestClient(web_app.app, base_url=local, headers={"Origin": local}) as client:
            bs_resp = client.get("/api/breakdown-studio/skills")
            assert bs_resp.status_code == 200
            bs_payload = bs_resp.json()
            assert bs_payload["total"] == 1
            assert bs_payload["defaultId"] == "skill-viral-breakdown"
            item = bs_payload["items"][0]
            assert item["name"] == "skill-viral-breakdown"
            assert item["enabled"] is True
            assert item["isDefault"] is True

            lib_resp = client.get("/api/skills")
            assert lib_resp.status_code == 200
            lib_item = next(s for s in lib_resp.json() if s["name"] == "skill-viral-breakdown")
            assert lib_item["enabled"] is True
            assert lib_item["origin"] == "builtin"

            detail_resp = client.get("/api/skill/skill-viral-breakdown")
            assert detail_resp.status_code == 200
            detail = detail_resp.json()
            assert detail["enabled"] is True
            assert detail["executable"] is True
            assert detail["origin"] == "builtin"
    finally:
        web_app._studio_reset()
