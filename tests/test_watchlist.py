"""RI-026 对标账号轻量底盘 + 可插拔 Skill 分析工作流后端测试。

覆盖：
1. 独立 SQLite 持久化（完全隔离临时目录）：增删改查、平台/关键词筛选、重复链接校验、手动记录更新、不做评论区；
2. 链接与分享文本解析 + 受控公开页读取：识别平台/账号名/简介/公开数据，遇到登录墙或验证码立即停止、绝不绕过；
3. 对标/竞品 Skill 发现（内置 skill-competitor-analysis + 受管目录 FOLLVKIT_SKILLS_DIR）：过滤停用/孤儿/无关技能；
4. 单账号与 1–5 账号对比深度分析：Token 粗估、Agent 执行与通用结果归一、无 Agent 明确降级本地结构化兜底、历史保存与回看、一键送选题库（幂等）；
5. FastAPI `/api/watchlist/*` 全链路 HTTP 接口（隔离临时目录，不触碰真实 outputs/ 与 profiles/）。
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

from follvkit.breakdown_studio.collector import PageResult
from follvkit.watchlist import WatchlistNotFound, WatchlistService, WatchlistStoreError
from follvkit.watchlist import parser as wl_parser, skills as wl_skills


def _install_managed_skill(
    managed_root: Path,
    name: str,
    *,
    description: str = "自定义对标分析 Skill",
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
        "请对所选对标账号做定制化拆解与对比。",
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


def _make_service(
    tmp_path: Path,
    *,
    fetcher=None,
    agent_runner=None,
    agent_info=None,
) -> tuple[WatchlistService, list[dict]]:
    ideas: list[dict] = []
    lock = threading.RLock()
    personas_dir = tmp_path / "profiles"
    personas_dir.mkdir(parents=True, exist_ok=True)

    def write(items: list[dict]) -> None:
        ideas[:] = items

    svc = WatchlistService(
        root=tmp_path / "watchlist_db",
        fetcher=fetcher or (lambda url, **kw: PageResult(url=url, status="failed", reason="offline test")),
        ideas_read=lambda: list(ideas),
        ideas_write=write,
        ideas_lock=lock,
        personas_dir=personas_dir,
        agent_runner=agent_runner,
        agent_info=agent_info,
        project_root=ROOT,
    )
    return svc, ideas


# ---- 1. 链接与分享文本解析 + 登录墙/验证码边界 -----------------------------

def test_parse_share_text_and_public_page_respects_login_wall():
    share = (
        "我在小红书发现了一个宝藏博主【阿满效率实验室 - 小红书】\n"
        "粉丝：12.6万 作品：184 获赞：68万\n"
        "简介：专注普通人的工作流拆解与复盘\n"
        "https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7a"
    )

    # 1) 平台返回登录墙：不绕过、不编造，保留已解析信息并明确说明受限
    restricted_fetcher = lambda url, **kw: PageResult(  # noqa: E731
        url=url,
        status="restricted",
        reason="页面返回登录/验证页，正文不可读",
        platform="小红书",
    )
    parsed_restricted = wl_parser.resolve_account_input(share, fetch=True, fetcher=restricted_fetcher)
    assert parsed_restricted["platform"] == "小红书"
    assert parsed_restricted["name"] == "阿满效率实验室"
    assert parsed_restricted["handle"] == "5f1a2b3c4d5e6f7a"
    assert parsed_restricted["bio"] == "专注普通人的工作流拆解与复盘"
    assert parsed_restricted["metrics"]["followers"] == "12.6万"
    assert parsed_restricted["metrics"]["works_count"] == "184"
    assert parsed_restricted["fetchStatus"] == "restricted"
    assert "不绕过登录/验证码" in parsed_restricted["fetchNote"]

    # 2) 公开页面可读：提取标题、简介与公开数字，不碰评论区
    public_fetcher = lambda url, **kw: PageResult(  # noqa: E731
        url=url,
        final_url=url,
        status="complete",
        platform="B站",
        title="老林拆书的个人空间 - 哔哩哔哩",
        description="每周深度拆解 2 本商业与方法论书籍，粉丝 8.3万，投稿 92",
        body="公开主页简介 获赞 31万",
    )
    parsed_public = wl_parser.resolve_account_input(
        "https://space.bilibili.com/12345678",
        fetch=True,
        fetcher=public_fetcher,
    )
    assert parsed_public["platform"] == "B站"
    assert parsed_public["name"] == "老林拆书"
    assert parsed_public["handle"] == "12345678"
    assert parsed_public["metrics"]["followers"] == "8.3万"
    assert parsed_public["metrics"]["works_count"] == "92"
    assert parsed_public["fetchStatus"] == "ok"
    assert "未读取评论区" in parsed_public["fetchNote"]


# ---- 2. 轻量底盘 CRUD + 刷新 + 记录更新 ------------------------------------

def test_watchlist_account_crud_refresh_and_updates(tmp_path):
    calls: list[str] = []

    def fake_fetcher(url: str, **kw):
        calls.append(url)
        return PageResult(
            url=url,
            final_url=url,
            status="complete",
            platform="知乎",
            title="产品老王 - 知乎",
            description="聊产品增长与内容定位，粉丝 5.2万，作品 64",
            body="公开主页",
        )

    svc, _ideas = _make_service(tmp_path, fetcher=fake_fetcher)
    created = svc.create_account({
        "input": "https://www.zhihu.com/people/product-wang",
        "niche": "产品方法论",
        "notes": "选题切口很锋利",
    })
    acc = created["account"]
    assert acc["name"] == "产品老王"
    assert acc["platform"] == "知乎"
    assert acc["metrics"]["followers"] == "5.2万"
    assert acc["notes"] == "选题切口很锋利"
    assert len(calls) == 1

    # 同 URL 不重复添加
    with pytest.raises(WatchlistStoreError, match="已在对标列表中"):
        svc.create_account({"input": "https://www.zhihu.com/people/product-wang"})

    # 编辑
    updated = svc.update_account(acc["id"], {
        "name": "产品老王（增长版）",
        "tags": "增长，复盘，方法论",
        "notes": "已更新备注",
    })
    assert updated["name"] == "产品老王（增长版）"
    assert updated["tags"] == ["增长", "复盘", "方法论"]

    # 记录最近更新（非评论区）
    upd_res = svc.add_account_update(acc["id"], {
        "title": "为什么 90% 的复盘文章没人看？",
        "publishedAt": "2026-12-20",
        "metricsText": "赞 3.1k · 藏 1.4k",
        "summary": "反常识开头 + 3 步模板",
    })
    assert len(upd_res["account"]["recentUpdates"]) == 1
    assert upd_res["account"]["metrics"]["last_post_title"] == "为什么 90% 的复盘文章没人看？"

    # 手动刷新：不覆盖用户备注
    refreshed = svc.refresh_account(acc["id"])
    assert refreshed["refreshed"] is True
    assert refreshed["account"]["notes"] == "已更新备注"

    # 查询筛选
    assert svc.list_accounts(platform="知乎")["total"] == 1
    assert svc.list_accounts(platform="抖音")["total"] == 0
    assert svc.list_accounts(query="增长版")["total"] == 1

    # 删除
    svc.delete_account(acc["id"])
    assert svc.list_accounts()["total"] == 0
    with pytest.raises(WatchlistNotFound):
        svc.get_account(acc["id"])


# ---- 3. 对标/竞品 Skill 发现（内置 + ~/.follvkit/skills 受管目录） ----------

def test_discover_builtin_and_managed_watchlist_skills(isolated_skills_dir):
    # 初始内置默认只有 skill-competitor-analysis（保证 1 个自动勾选体验）
    initial = wl_skills.discover_watchlist_skills(ROOT)
    assert [s["name"] for s in initial] == ["skill-competitor-analysis"]
    default = initial[0]
    assert default["isDefault"] is True
    assert default["displayName"] == "竞品分析"
    assert default["requiresAgent"] is False
    assert "competitor" in default["tags"]

    # 安装多种标记方式的受管 Skill：应自动发现已启用且带标记的，过滤停用/无关/孤儿
    _install_managed_skill(
        isolated_skills_dir,
        "my-niche-benchmark",
        description="横向对比 1-5 个同赛道账号定位",
        tags=["benchmark", "watchlist"],
        enabled=True,
    )
    _install_managed_skill(
        isolated_skills_dir,
        "account-radar-pro",
        description="按人设矩阵拆解竞品账号",
        skill_md_extra="metadata:\n  tags:\n    - competitor-analysis",
        enabled=True,
    )
    _install_managed_skill(
        isolated_skills_dir,
        "meta-watchlist-kit",
        description="通过 FollvKit-META 声明对标能力",
        meta_md="# Meta\n- 能力标签：`对标分析`\n",
        enabled=True,
    )
    # 停用项：不出现
    _install_managed_skill(
        isolated_skills_dir,
        "disabled-competitor-lab",
        tags=["competitor"],
        enabled=False,
    )
    # 无关项（例如爆款拆解或视频剪辑）：不误收
    _install_managed_skill(
        isolated_skills_dir,
        "custom-viral-breakdown",
        tags=["viral-breakdown"],
        enabled=True,
    )
    # 孤儿目录（未写入 installed.json）：不出现
    _install_managed_skill(
        isolated_skills_dir,
        "orphan-benchmark-skill",
        tags=["benchmark"],
        register_manifest=False,
    )

    discovered = wl_skills.discover_watchlist_skills(ROOT)
    names = [s["name"] for s in discovered]
    assert names[0] == "skill-competitor-analysis"
    assert set(names) == {
        "skill-competitor-analysis",
        "my-niche-benchmark",
        "account-radar-pro",
        "meta-watchlist-kit",
    }
    ext = next(s for s in discovered if s["name"] == "my-niche-benchmark")
    assert ext["requiresAgent"] is True
    assert ext["supportedEngines"] == ["agent"]


# ---- 4. 单账号 & 1–5 账号对比分析 + 降级兜底 + 通用结果 + 送选题库 ----------

def test_analysis_local_fallback_compare_history_and_export_idea(tmp_path, isolated_skills_dir):
    # 无可用 Agent 运行时
    svc, ideas = _make_service(
        tmp_path,
        agent_runner=None,
        agent_info=lambda: {"available": False, "runtime": "none", "model": "未配置"},
    )
    acc1 = svc.create_account({"name": "账号甲", "platform": "小红书", "niche": "效率工具", "bio": "只分享真实工具工作流"})["account"]
    acc2 = svc.create_account({"name": "账号乙", "platform": "抖音", "niche": "效率工具", "notes": "口播节奏极快"})["account"]
    svc.add_account_update(acc1["id"], {"title": "Notion 极简周复盘模板", "publishedAt": "2026-12-22"})

    # 预览：local 模式 0 tokens，agent 模式估算 >0
    preview_local = svc.preview_analysis({"accountIds": [acc1["id"], acc2["id"]], "engine": "local"})
    assert preview_local["mode"] == "compare"
    assert preview_local["estimate"]["totalTokens"] == 0
    preview_agent = svc.preview_analysis({"accountIds": [acc1["id"], acc2["id"]], "engine": "agent"})
    assert preview_agent["estimate"]["callsModel"] is True
    assert preview_agent["estimate"]["totalTokens"] > 0

    # 未授权外部调用被拒绝
    with pytest.raises(WatchlistStoreError, match="authorizeExternal"):
        svc.run_analysis({"accountIds": [acc1["id"]], "engine": "agent", "authorizeExternal": False})

    # 无 Agent 时调用默认 Skill（agent 请求）：明确降级到本地结构化兜底，绝不静默失败
    analysis = svc.run_analysis({
        "accountIds": [acc1["id"], acc2["id"]],
        "skill": "skill-competitor-analysis",
        "engine": "agent",
        "authorizeExternal": True,
        "focus": "对比两人选题与差异化机会",
    })
    assert analysis["mode"] == "compare"
    assert analysis["engine"] == "local"
    assert analysis["fallbackUsed"] is True
    assert "降级" in analysis["fallbackNotice"]
    assert analysis["result"]["available"] is True
    assert len(analysis["result"]["sections"]) >= 4
    assert len(analysis["result"]["extras"]["ideas"]) >= 2
    assert "账号甲" in analysis["markdown"] and "账号乙" in analysis["markdown"]

    # 历史记录持久化
    history = svc.list_analyses()
    assert history["total"] == 1
    assert history["items"][0]["id"] == analysis["id"]

    # 一键送入选题库（幂等）
    first_idea = analysis["result"]["extras"]["ideas"][0]
    exp1 = svc.export_idea(analysis["id"], {"idea_id": first_idea["id"]})
    assert exp1["ok"] is True
    assert exp1["already"] is False
    assert len(ideas) == 1
    assert ideas[0]["source"] == "对标账号"
    assert ideas[0]["title"] == first_idea["title"]

    exp2 = svc.export_idea(analysis["id"], {"idea_id": first_idea["id"]})
    assert exp2["already"] is True
    assert len(ideas) == 1

    # 受管外部 Skill 无 Agent 时明确报错（不静默失败）
    _install_managed_skill(isolated_skills_dir, "custom-competitor-deep", tags=["competitor"], enabled=True)
    with pytest.raises(WatchlistStoreError, match="Agent 运行时"):
        svc.run_analysis({
            "accountIds": [acc1["id"]],
            "skill": "custom-competitor-deep",
            "engine": "agent",
            "authorizeExternal": True,
        })

    # 超过 5 个账号拒绝
    extra_ids = [svc.create_account({"name": f"账号{i}", "platform": "B站"})["account"]["id"] for i in range(3, 7)]
    with pytest.raises(WatchlistStoreError, match="最多支持 5 个"):
        svc.run_analysis({"accountIds": [acc1["id"], acc2["id"], *extra_ids], "engine": "local"})


def test_analysis_with_agent_and_external_skill_normalizes_result(tmp_path, isolated_skills_dir):
    _install_managed_skill(
        isolated_skills_dir,
        "custom-benchmark-json",
        description="输出自定义 JSON 的外部对标 Skill",
        tags=["benchmark"],
        enabled=True,
    )
    captured_prompts: list[str] = []

    def fake_agent(prompt: str, **kw) -> str:
        captured_prompts.append(prompt)
        return json.dumps({
            "title": "自定义对标拆解报告",
            "summary": "该账号靠强反差选题与固定周更拿下垂直人群信任。",
            "sections": [
                {"title": "人设与内容护城河", "markdown": "- 核心标签：一线实战复盘\n- 弱点：缺少工具实操清单"},
                {"title": "差异化切入建议", "markdown": "用 3 分钟速查清单切入同一受众。"},
            ],
            "ideas": [
                {
                    "title": "把复杂复盘缩成一页纸：新手 10 分钟上手清单",
                    "angle": "轻量化工具清单切入",
                    "audience": "刚起号的个人创作者",
                    "risk": "避免照搬原账号案例",
                }
            ],
        }, ensure_ascii=False)

    svc, ideas = _make_service(
        tmp_path,
        agent_runner=fake_agent,
        agent_info=lambda: {"available": True, "runtime": "codex", "model": "gpt-5-codex"},
    )
    acc = svc.create_account({"name": "实战老周", "platform": "小红书", "bio": "专注自媒体复盘"})["account"]
    analysis = svc.run_analysis({
        "accountIds": [acc["id"]],
        "skill": "custom-benchmark-json",
        "engine": "agent",
        "authorizeExternal": True,
    })
    assert len(captured_prompts) == 1
    assert "实战老周" in captured_prompts[0]
    assert analysis["engine"] == "agent"
    assert analysis["fallbackUsed"] is False
    assert analysis["result"]["summary"] == "该账号靠强反差选题与固定周更拿下垂直人群信任。"
    assert [s["title"] for s in analysis["result"]["sections"]] == ["人设与内容护城河", "差异化切入建议"]
    assert len(analysis["result"]["extras"]["ideas"]) == 1

    # 外部 Skill 产出的 idea 同样可一键送入选题库
    idea = analysis["result"]["extras"]["ideas"][0]
    exp = svc.export_idea(analysis["id"], {"idea_id": idea["id"]})
    assert exp["ok"] is True
    assert len(ideas) == 1
    assert ideas[0]["title"] == "把复杂复盘缩成一页纸：新手 10 分钟上手清单"


# ---- 5. 回归：通用站点标题过滤、超时/离线快速降级 ------------------------

def test_generic_platform_site_titles_are_filtered_out(tmp_path):
    cases = [
        ("https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7a", "小红书", "小红书 - 你的生活兴趣社区", "小红书，你的生活兴趣社区"),
        ("https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7b", "小红书", "小红书", ""),
        ("https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7c", "小红书", "的主页 - 小红书", ""),
        ("https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7d", "小红书", "小红书_你的生活兴趣社区", ""),
        ("https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7e", "小红书", "小红书官网", ""),
        ("https://www.douyin.com/user/MS4wLjABAAAA1234", "抖音", "抖音-记录美好生活", "记录美好生活"),
        ("https://space.bilibili.com/998877", "B站", "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili", ""),
        ("https://www.zhihu.com/people/demo-id", "知乎", "知乎 - 有问题，就会有答案", "有问题，就会有答案"),
    ]
    for url, platform, site_title, site_desc in cases:
        fetcher = lambda u, _p=platform, _t=site_title, _d=site_desc, **kw: PageResult(  # noqa: E731
            url=u,
            final_url=u,
            status="complete",
            platform=_p,
            title=_t,
            description=_d,
            body="",
        )
        parsed = wl_parser.resolve_account_input(url, fetch=True, fetcher=fetcher)
        assert parsed["name"] == "", f"不应把通用站点标题 {site_title!r} 当作账号名"
        assert parsed["bio"] == "", f"不应把平台标语 {site_desc!r} 当作简介"
        assert parsed["fetchStatus"] == "partial"
        assert "平台通用标题" in parsed["fetchNote"]

    # 创建账号时绝不存站点标题，改回退为可编辑账号 ID 并给出修改提示
    xhs_url = "https://www.xiaohongshu.com/user/profile/5f1a2b3c4d5e6f7a"
    svc, _ = _make_service(
        tmp_path,
        fetcher=lambda u, **kw: PageResult(
            url=u,
            final_url=u,
            status="complete",
            platform="小红书",
            title="小红书 - 你的生活兴趣社区",
            description="你的生活兴趣社区",
            body="",
        ),
    )
    created = svc.create_account({"input": xhs_url})
    assert "你的生活兴趣社区" not in created["account"]["name"]
    assert created["account"]["name"] == "小红书账号 5f1a2b3c4d5e6f7a"
    assert "账号 ID" in created["account"]["fetchNote"]

    # 无 handle 短链仅返回站点通用标题时，不存站点标题并提示用户手动填写名称
    with pytest.raises(WatchlistStoreError, match="手动填写账号名称"):
        svc.create_account({"input": "https://xhslink.com/m/shortdemo"})

    # 真实博主昵称带「的主页 - 小红书」、或 author 为通用站点名而 title 含真实昵称时，仍能正常提取
    real_xhs = wl_parser.resolve_account_input(
        "https://www.xiaohongshu.com/user/profile/11223344",
        fetch=True,
        fetcher=lambda u, **kw: PageResult(
            url=u,
            final_url=u,
            status="complete",
            platform="小红书",
            author="小红书",
            title="阿满的主页 - 小红书",
            description="分享极简工作流",
            body="",
        ),
    )
    assert real_xhs["name"] == "阿满"
    assert real_xhs["bio"] == "分享极简工作流"

    # 以平台名开头但属于真实创作者昵称的标题不应误杀
    creator_xhs = wl_parser.resolve_account_input(
        "https://www.xiaohongshu.com/user/profile/55667788",
        fetch=True,
        fetcher=lambda u, **kw: PageResult(
            url=u,
            final_url=u,
            status="complete",
            platform="小红书",
            title="小红书运营老张的主页 - 小红书",
            description="聊增长与内容结构",
            body="",
        ),
    )
    assert creator_xhs["name"] == "小红书运营老张"


def test_agent_timeout_and_offline_gateway_fast_fallback(tmp_path, monkeypatch, isolated_skills_dir):
    import time
    import app as web_app

    # 1) 模拟卡死 Agent（sleep 5s）+ 短超时 0.15s：必须快速返回本地降级，绝不卡死
    def hanging_agent(prompt: str, **kw) -> str:
        time.sleep(5.0)
        return "too late"

    svc = WatchlistService(
        root=tmp_path / "timeout_watchlist",
        agent_runner=hanging_agent,
        agent_info=lambda: {"available": True, "runtime": "openclaw", "model": "demo"},
        project_root=ROOT,
        agent_timeout=0.15,
    )
    acc = svc.create_account({"name": "超时测试账号", "platform": "小红书", "fetch": False})["account"]

    started = time.monotonic()
    analysis = svc.run_analysis({
        "accountIds": [acc["id"]],
        "skill": "skill-competitor-analysis",
        "engine": "agent",
        "authorizeExternal": True,
    })
    elapsed = time.monotonic() - started
    assert elapsed < 1.5, f"超时降级耗时过长：{elapsed:.2f}s"
    assert analysis["engine"] == "local"
    assert analysis["fallbackUsed"] is True
    assert "超时" in analysis["fallbackNotice"]
    assert analysis["result"]["available"] is True

    # 2) Agent 返回错误哨兵文本（如 '⏱️ 请求超时' / '❌ agent 执行失败'）同样快速降级
    svc_err = WatchlistService(
        root=tmp_path / "sentinel_watchlist",
        agent_runner=lambda prompt, **kw: "⏱️ 请求超时",
        agent_info=lambda: {"available": True, "runtime": "openclaw", "model": "demo"},
        project_root=ROOT,
        agent_timeout=2.0,
    )
    acc2 = svc_err.create_account({"name": "错误哨兵账号", "platform": "抖音", "fetch": False})["account"]
    res2 = svc_err.run_analysis({
        "accountIds": [acc2["id"]],
        "skill": "skill-competitor-analysis",
        "engine": "agent",
        "authorizeExternal": True,
    })
    assert res2["fallbackUsed"] is True
    assert res2["engine"] == "local"

    # 3) 受管外部 Skill 超时时快速报错，不挂起
    _install_managed_skill(isolated_skills_dir, "slow-benchmark-ext", tags=["benchmark"], enabled=True)
    with pytest.raises(WatchlistStoreError, match="超时"):
        svc.run_analysis({
            "accountIds": [acc["id"]],
            "skill": "slow-benchmark-ext",
            "engine": "agent",
            "authorizeExternal": True,
        })

    # 4) OpenClaw Gateway 离线时 _watchlist_agent_info 立刻判定不可用
    monkeypatch.setattr(web_app, "_studio_agent_info", lambda: {
        "available": True, "runtime": "openclaw", "model": "demo", "note": "installed",
    })
    monkeypatch.setattr(web_app, "check_gateway", lambda: False)
    info = web_app._watchlist_agent_info()
    assert info["available"] is False
    assert "Gateway" in info["note"]


# ---- 6. FastAPI HTTP 路由端到端测试（完全隔离临时目录） --------------------

def test_watchlist_http_endpoints_isolated(tmp_path, monkeypatch, isolated_skills_dir):
    import app as web_app

    watchlist_dir = tmp_path / "http_watchlist"
    ideas_file = tmp_path / "_ideas.json"
    monkeypatch.setenv("FOLLVKIT_WATCHLIST_DIR", str(watchlist_dir))
    monkeypatch.setattr(web_app, "IDEAS_FILE", ideas_file)
    monkeypatch.setattr(web_app, "_studio_agent_info", lambda: {
        "available": False, "runtime": "none", "model": "未配置", "note": "测试无 Agent"
    })
    web_app._watchlist_reset()

    try:
        local = "http://localhost:7860"
        with TestClient(web_app.app, base_url=local, headers={"Origin": local}) as client:
            caps = client.get("/api/watchlist/capabilities")
            assert caps.status_code == 200
            assert caps.json()["limits"]["maxCompareAccounts"] == 5
            assert caps.json()["limits"]["commentsSupported"] is False

            skills_res = client.get("/api/watchlist/skills")
            assert skills_res.status_code == 200
            skill_names = [s["name"] for s in skills_res.json()["items"]]
            assert "skill-competitor-analysis" in skill_names

            # 解析分享文本（不联网 fetch=false）
            parse_res = client.post("/api/watchlist/parse", json={
                "input": "我在抖音发现宝藏博主【效率小课】 粉丝 9.8万 简介：每天一条效率技巧",
                "fetch": False,
            })
            assert parse_res.status_code == 200
            assert parse_res.json()["name"] == "效率小课"
            assert parse_res.json()["platform"] == "抖音"

            # 创建账号
            create_res = client.post("/api/watchlist/accounts", json={
                "name": "效率小课",
                "platform": "抖音",
                "bio": "每天一条效率技巧",
                "fetch": False,
            })
            assert create_res.status_code == 200
            acc_id = create_res.json()["account"]["id"]

            # 列表
            list_res = client.get("/api/watchlist/accounts")
            assert list_res.status_code == 200
            assert list_res.json()["total"] == 1

            # 记录更新
            upd_res = client.post(f"/api/watchlist/accounts/{acc_id}/updates", json={
                "title": "早起 30 分钟怎么排优先级",
                "publishedAt": "2026-12-24",
            })
            assert upd_res.status_code == 200
            assert len(upd_res.json()["account"]["recentUpdates"]) == 1

            # 执行本地结构化兜底分析
            run_res = client.post("/api/watchlist/analyses", json={
                "accountIds": [acc_id],
                "skill": "skill-competitor-analysis",
                "engine": "local",
            })
            assert run_res.status_code == 200
            analysis_id = run_res.json()["id"]
            assert run_res.json()["result"]["available"] is True

            # 送入选题库
            idea_res = client.post(f"/api/watchlist/analyses/{analysis_id}/ideas", json={})
            assert idea_res.status_code == 200
            assert idea_res.json()["ok"] is True
            saved_ideas = json.loads(ideas_file.read_text(encoding="utf-8"))
            assert len(saved_ideas) == 1
            assert saved_ideas[0]["source"] == "对标账号"

            # 删除历史与账号
            assert client.delete(f"/api/watchlist/analyses/{analysis_id}").status_code == 200
            assert client.delete(f"/api/watchlist/accounts/{acc_id}").status_code == 200
    finally:
        web_app._watchlist_reset()
