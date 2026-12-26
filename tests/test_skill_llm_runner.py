"""RI-029 单元测试：原生大模型 Skill 执行器（Direct LLM Runner）与全链路去 OpenClaw 强依赖验证。

覆盖范围：
1. 主流大模型配置解析（FOLLVKIT_DIRECT_API_* / OpenAI / DeepSeek / OpenRouter / 硅基流动 / Anthropic / 中转站 / openclaw.json 自定义供应商）与占位符拦截；
2. OpenAI 兼容协议与 Anthropic Messages 协议 HTTP 直连调用（MockTransport）、凭据脱敏、超时与错误处理；
3. 三级优先级与降级策略：原生 API Key 优先 → 无 Key 且 OpenClaw Gateway 在线兼容 → 两者皆无清晰提示「请先在设置中配置大模型 API Key」；
4. 爆款拆解 / 对标分析 / 内容页用 Skill / 合规审核四条 Skill 执行链路原生直连跑通（无需 OpenClaw）、结果标明模型名、无 Key 引导与超时安全处理；
5. FastAPI Web 路由隔离端到端验证。
"""
from __future__ import annotations

import json
from pathlib import Path
import sys

import httpx
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "web") not in sys.path:
    sys.path.insert(0, str(ROOT / "web"))

from follvkit import content_skills, skill_llm_runner
from follvkit.breakdown_studio.service import StudioService
from follvkit.content_workspace import ContentStore
from follvkit.watchlist.service import WatchlistService, WatchlistStoreError

_REAL_HTTPX_CLIENT = httpx.Client


def _mock_httpx_client(monkeypatch, handler):
    def _factory(**kwargs):
        kwargs.pop("transport", None)
        return _REAL_HTTPX_CLIENT(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(skill_llm_runner.httpx, "Client", _factory)


def _install_managed_skill(
    skills_dir: Path,
    name: str,
    *,
    description: str,
    tags: list[str],
    layer: str = "produce",
    body: str = "请按本 Skill 规范执行分析并输出清晰中文 Markdown。",
) -> Path:
    skill_dir = skills_dir / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    tags_line = f"tags: [{', '.join(tags)}]\n" if tags else ""
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\nlayer: {layer}\n{tags_line}---\n\n# {name}\n\n{body}\n",
        encoding="utf-8",
    )
    manifest_path = skills_dir / "installed.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {
        "version": 1, "installed": {},
    }
    manifest["installed"][name] = {
        "name": name,
        "origin": "imported",
        "enabled": True,
        "layer": layer,
        "description": description,
        "tags": tags,
        "source": {"type": "local", "value": f"local://{name}"},
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return skill_dir


# ---- 1. 多供应商配置解析 ---------------------------------------------------

def test_resolve_llm_config_supports_major_providers_and_rejects_placeholders(tmp_path):
    # OpenAI 兼容（DeepSeek baseUrl）
    ds = skill_llm_runner.resolve_llm_config(env={
        "OPENAI_API_KEY": "sk-test-deepseek-real",
        "OPENAI_BASE_URL": "https://api.deepseek.com/v1",
        "OPENAI_MODEL": "deepseek-chat",
    })
    assert ds is not None
    assert ds.provider == "deepseek"
    assert ds.protocol == "openai"
    assert ds.model == "deepseek-chat"
    assert ds.base_url == "https://api.deepseek.com/v1"

    # OpenRouter
    or_cfg = skill_llm_runner.resolve_llm_config(env={
        "OPENROUTER_API_KEY": "sk-or-v1-test-key",
        "OPENROUTER_MODEL": "anthropic/claude-3.5-sonnet",
    })
    assert or_cfg is not None
    assert or_cfg.provider == "openrouter"
    assert or_cfg.protocol == "openai"
    assert or_cfg.model == "anthropic/claude-3.5-sonnet"

    # 硅基流动
    sf_cfg = skill_llm_runner.resolve_llm_config(env={
        "SILICONFLOW_API_KEY": "sk-sf-test-key",
        "SILICONFLOW_MODEL": "Qwen/Qwen2.5-72B-Instruct",
    })
    assert sf_cfg is not None
    assert sf_cfg.provider == "siliconflow"
    assert sf_cfg.model == "Qwen/Qwen2.5-72B-Instruct"

    # Anthropic（自动去掉 anthropic/ 前缀）
    ant_cfg = skill_llm_runner.resolve_llm_config(env={
        "ANTHROPIC_API_KEY": "sk-ant-test-key",
        "CLAUDE_MODEL": "anthropic/claude-sonnet-4-6",
    })
    assert ant_cfg is not None
    assert ant_cfg.provider == "anthropic"
    assert ant_cfg.protocol == "anthropic"
    assert ant_cfg.model == "claude-sonnet-4-6"

    # FOLLVKIT_DIRECT_API_*（本地无 Key 网关允许，远程无 Key 拒绝）
    local_direct = skill_llm_runner.resolve_llm_config(env={
        "FOLLVKIT_DIRECT_API_BASE_URL": "http://127.0.0.1:50288/v1",
        "FOLLVKIT_DIRECT_API_MODEL": "local-qwen",
    })
    assert local_direct is not None
    assert local_direct.provider == "direct-api"
    assert local_direct.is_loopback is True

    remote_keyless = skill_llm_runner.resolve_llm_config(env={
        "FOLLVKIT_DIRECT_API_BASE_URL": "https://api.openai.com/v1",
        "FOLLVKIT_DIRECT_API_MODEL": "gpt-4o-mini",
    })
    assert remote_keyless is None

    # 占位符 Key 一律拒绝
    for bad in ("your-api-key", "YOUR_API_KEY", "xxx", "REPLACE_ME", "<api-key>"):
        assert skill_llm_runner.resolve_llm_config(env={"OPENAI_API_KEY": bad}) is None

    # openclaw.json 自定义供应商（无需 OpenClaw 启动即可直连，且遵循 primary 排序）
    oc_file = tmp_path / "openclaw.json"
    oc_file.write_text(json.dumps({
        "agents": {"defaults": {"model": {"primary": "myqwen/qwen-max"}}},
        "models": {
            "providers": {
                "myqwen": {
                    "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                    "apiKey": "sk-custom-qwen-key",
                    "models": [{"id": "qwen-max"}],
                },
            },
        },
    }), encoding="utf-8")
    custom_cfg = skill_llm_runner.resolve_llm_config(
        env={"OPENAI_API_KEY": "sk-openai-secondary"},
        openclaw_config_path=oc_file,
    )
    assert custom_cfg is not None
    assert custom_cfg.provider == "myqwen"
    assert custom_cfg.model == "qwen-max"


# ---- 2. OpenAI 兼容 & Anthropic 协议直连 + 超时与脱敏 -----------------------

def test_call_llm_openai_and_anthropic_protocols_and_error_handling():
    captured_requests: list[tuple[str, dict, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_requests.append((str(request.url), dict(request.headers), body))
        if str(request.url).endswith("/chat/completions"):
            return httpx.Response(200, json={
                "model": "deepseek-chat",
                "choices": [{"message": {"role": "assistant", "content": "## 分析结论\n原生直连成功"}}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 35, "total_tokens": 155},
            })
        if str(request.url).endswith("/v1/messages"):
            return httpx.Response(200, json={
                "model": "claude-sonnet-4-6",
                "content": [{"type": "text", "text": "## Claude 输出\n结构清晰"}],
                "usage": {"input_tokens": 100, "output_tokens": 40},
            })
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        openai_cfg = skill_llm_runner.LLMProviderConfig(
            provider="deepseek",
            protocol="openai",
            base_url="https://api.deepseek.com/v1",
            api_key="sk-secret-openai-99999",
            model="deepseek-chat",
            source="DEEPSEEK_API_KEY",
        )
        res1 = skill_llm_runner.call_llm(openai_cfg, prompt="测试拆解", http_client=client)
        assert res1["text"] == "## 分析结论\n原生直连成功"
        assert res1["model"] == "deepseek-chat"
        assert res1["usage"]["total_tokens"] == 155
        assert captured_requests[0][0] == "https://api.deepseek.com/v1/chat/completions"
        assert captured_requests[0][1]["authorization"] == "Bearer sk-secret-openai-99999"

        ant_cfg = skill_llm_runner.LLMProviderConfig(
            provider="anthropic",
            protocol="anthropic",
            base_url="https://api.anthropic.com",
            api_key="sk-ant-secret-88888",
            model="claude-sonnet-4-6",
            source="ANTHROPIC_API_KEY",
        )
        res2 = skill_llm_runner.call_llm(ant_cfg, prompt="测试合规", http_client=client)
        assert "Claude 输出" in res2["text"]
        assert res2["model"] == "claude-sonnet-4-6"
        assert captured_requests[1][0] == "https://api.anthropic.com/v1/messages"
        assert captured_requests[1][1]["x-api-key"] == "sk-ant-secret-88888"
        assert captured_requests[1][1]["anthropic-version"] == "2023-06-01"

    # 超时处理：清晰报超时，不挂死
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    with httpx.Client(transport=httpx.MockTransport(timeout_handler)) as slow_client:
        with pytest.raises(skill_llm_runner.DirectLLMError) as exc_info:
            skill_llm_runner.call_llm(openai_cfg, prompt="slow", timeout=1.5, http_client=slow_client)
        assert exc_info.value.code == "timeout"
        assert "超时" in str(exc_info.value)

    # 鉴权失败：绝不泄露原始 Key
    def auth_err_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "Invalid key sk-secret-openai-99999"}})

    with httpx.Client(transport=httpx.MockTransport(auth_err_handler)) as err_client:
        with pytest.raises(skill_llm_runner.DirectLLMError) as exc_info:
            skill_llm_runner.call_llm(openai_cfg, prompt="bad", http_client=err_client)
        assert exc_info.value.code == "auth_error"
        assert "sk-secret-openai-99999" not in str(exc_info.value)
        assert "401" in str(exc_info.value)


# ---- 3. 三级优先级与降级策略 -----------------------------------------------

def test_runtime_priority_direct_llm_over_openclaw_and_clear_no_key_guidance():
    # Priority 1: 配置原生 API Key 时直接命中 direct-llm，绝不探测 OpenClaw Gateway
    def forbidden_gateway_check() -> bool:
        raise AssertionError("配置原生 API Key 后不应依赖或探测 OpenClaw Gateway")

    p1 = skill_llm_runner.resolve_skill_runtime(
        env={"DEEPSEEK_API_KEY": "sk-ds-valid-key", "DEEPSEEK_MODEL": "deepseek-chat"},
        harness_runtime="openclaw",
        openclaw_gateway_check=forbidden_gateway_check,
    )
    assert p1["available"] is True
    assert p1["mode"] == "direct-llm"
    assert p1["runtime"] == "direct-llm"
    assert p1["model"] == "deepseek-chat"
    assert "无需安装或启动 OpenClaw" in p1["note"]

    # Priority 2: 未配置原生 Key，但 OpenClaw Gateway 在线 → 兼容走 OpenClaw
    p2 = skill_llm_runner.resolve_skill_runtime(
        env={},
        harness_runtime="openclaw",
        harness_model="openclaw-demo",
        openclaw_gateway_check=lambda: True,
    )
    assert p2["available"] is True
    assert p2["mode"] == "openclaw"
    assert p2["runtime"] == "openclaw"
    assert p2["model"] == "openclaw-demo"

    # Priority 3: 两者均未配置 → 清晰引导「请先在设置中配置大模型 API Key」
    p3 = skill_llm_runner.resolve_skill_runtime(
        env={},
        harness_runtime="api",
        openclaw_gateway_check=lambda: False,
    )
    assert p3["available"] is False
    assert p3["mode"] == "none"
    assert "请先在设置中配置大模型 API Key" in p3["note"]


# ---- 4. 四条 Skill 链路原生直连（爆款拆解 / 对标分析 / 内容用 Skill / 合规审核）

def test_breakdown_studio_direct_llm_execution_and_timeout(tmp_path, monkeypatch):
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    _install_managed_skill(
        managed_dir,
        "direct-emotion-breakdown",
        description="情绪节奏拆解技能",
        tags=["breakdown", "viral-breakdown"],
        body="按情绪转折、可复刻动作与候选题三部分拆解作品。",
    )

    seen_prompts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_prompts.append(body["messages"][-1]["content"])
        return httpx.Response(200, json={
            "model": "deepseek-chat",
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": json.dumps({
                        "title": "情绪反差爆款拆解",
                        "summary": "标题先立期待再反差落地，激发评论自证。",
                        "sections": [
                            {"title": "情绪转折", "markdown": "开篇用轻松自评，正文反转呈现真实问题。"},
                            {"title": "可复刻动作", "markdown": "- 用第一人称自查句式做标题"},
                        ],
                        "ideas": [{
                            "title": "我以为很自律的 3 个习惯，其实都在消耗精力",
                            "angle": "反差自查清单",
                            "audience": "上班族",
                            "risk": "避免绝对化表述",
                            "sourceQuote": "每天早起喝冰美式，结果两周后胃疼",
                        }],
                        "sources": [],
                        "missing": [],
                    }, ensure_ascii=False),
                },
            }],
        })

    _mock_httpx_client(monkeypatch, handler)
    info_fn, runner_fn = skill_llm_runner.make_direct_runner(
        env={"DEEPSEEK_API_KEY": "sk-test-ds-01", "DEEPSEEK_MODEL": "deepseek-chat"},
    )
    svc = StudioService(
        root=tmp_path / "studio",
        agent_info=info_fn,
        agent_runner=runner_fn,
        synchronous=True,
        project_root=ROOT,
    )
    caps = svc.capabilities()
    assert caps["engine"]["agent"]["available"] is True
    assert caps["engine"]["agent"]["model"] == "deepseek-chat"

    work = svc.create_work({
        "title": "我感觉自己作息很健康啊",
        "body": "每天早起喝冰美式，结果两周后胃疼，才发现是伪自律。",
        "platform": "小红书",
    })["work"]

    run = svc.create_run(work["id"], {
        "skill": "direct-emotion-breakdown",
        "settings": {"engine": "agent"},
        "authorizeExternal": True,
    })
    assert run["run"]["status"] == "success"
    assert run["result"]["engine"]["model"] == "deepseek-chat"
    assert run["run"]["engine"]["actual"]["model"] == "deepseek-chat"
    assert run["result"]["sourceSkill"]["name"] == "direct-emotion-breakdown"
    assert any("情绪转折" in sec["title"] for sec in run["result"]["sections"])
    assert len(run["result"]["extras"]["ideas"]) == 1
    assert "每天早起喝冰美式" in seen_prompts[0]
    assert "按情绪转折、可复刻动作与候选题三部分拆解作品" in seen_prompts[0]

    # 超时：干净标记 failed，不崩溃不挂死
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=request)

    _mock_httpx_client(monkeypatch, timeout_handler)
    timeout_run = svc.create_run(work["id"], {
        "skill": "direct-emotion-breakdown",
        "settings": {"engine": "agent"},
        "authorizeExternal": True,
    })
    assert timeout_run["run"]["status"] == "failed"
    assert "超时" in timeout_run["run"]["error"]


def test_watchlist_direct_llm_execution_no_key_and_timeout(tmp_path, monkeypatch):
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    _install_managed_skill(
        managed_dir,
        "direct-benchmark-skill",
        description="受管对标分析技能",
        tags=["watchlist", "benchmark"],
        body="从定位、选题规律与差异化机会三方面分析对标账号。",
    )

    captured: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured.append(body["messages"][-1]["content"])
        return httpx.Response(200, json={
            "model": "gpt-4o-mini",
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": (
                        "## 账号定位拆解\n聚焦打工人效率工具实测。\n\n"
                        "## 差异化切入建议\n切入 10 分钟内可落地的轻清单模板。"
                    ),
                },
            }],
        })

    _mock_httpx_client(monkeypatch, handler)
    info_fn, runner_fn = skill_llm_runner.make_direct_runner(
        env={"OPENAI_API_KEY": "sk-test-openai-01", "OPENAI_MODEL": "gpt-4o-mini"},
    )
    svc = WatchlistService(
        root=tmp_path / "watchlist",
        agent_info=info_fn,
        agent_runner=runner_fn,
        project_root=ROOT,
        agent_timeout=2.0,
    )
    acc = svc.create_account({
        "name": "极简效率志",
        "platform": "小红书",
        "bio": "每天分享一个可复制的效率工作流",
        "notes": "封面统一留白卡片风格",
        "fetch": False,
    })["account"]

    res = svc.run_analysis({
        "accountIds": [acc["id"]],
        "skill": "direct-benchmark-skill",
        "engine": "agent",
        "authorizeExternal": True,
    })
    assert res["engine"] == "agent"
    assert res["fallbackUsed"] is False
    assert res["model"] == "gpt-4o-mini"
    assert res["result"]["engine"]["model"] == "gpt-4o-mini"
    assert "极简效率志" in captured[0]
    assert "从定位、选题规律与差异化机会三方面分析对标账号" in captured[0]

    # 超时：默认内置 Skill 快速降级为本地结构化分析；受管 Skill 明确报超时
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=request)

    _mock_httpx_client(monkeypatch, timeout_handler)
    degraded_timeout = svc.run_analysis({
        "accountIds": [acc["id"]],
        "skill": "skill-competitor-analysis",
        "engine": "agent",
        "authorizeExternal": True,
    })
    assert degraded_timeout["engine"] == "local"
    assert degraded_timeout["fallbackUsed"] is True
    assert "超时" in degraded_timeout["fallbackNotice"]

    with pytest.raises(WatchlistStoreError, match="超时"):
        svc.run_analysis({
            "accountIds": [acc["id"]],
            "skill": "direct-benchmark-skill",
            "engine": "agent",
            "authorizeExternal": True,
        })

    # 无 API Key 时清晰引导「请先在设置中配置大模型 API Key」并保留安全降级
    no_key_info, no_key_runner = skill_llm_runner.make_direct_runner(env={})
    svc_no_key = WatchlistService(
        root=tmp_path / "watchlist_nokey",
        agent_info=no_key_info,
        agent_runner=no_key_runner,
        project_root=ROOT,
    )
    acc_nk = svc_no_key.create_account({"name": "无Key测试号", "platform": "抖音", "fetch": False})["account"]
    fallback_res = svc_no_key.run_analysis({
        "accountIds": [acc_nk["id"]],
        "skill": "skill-competitor-analysis",
        "engine": "agent",
        "authorizeExternal": True,
    })
    assert fallback_res["fallbackUsed"] is True
    assert "请先在设置中配置大模型 API Key" in fallback_res["fallbackNotice"]


def test_content_skill_and_compliance_direct_llm_no_key_and_timeout(tmp_path, monkeypatch):
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()
    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    store = ContentStore(tmp_path / "outputs")
    draft = store.create()
    saved = store.save(draft["id"], {
        **draft,
        "title": "全网第一效率工具清单",
        "body": "加微信领取 100% 有效的自动化脚本。",
        "tags": "效率,工具",
        "platforms": ["xiaohongshu"],
    })

    # 1) 内容页润色 Skill + 合规审核 Skill 原生 OpenAI 兼容直连
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        user_msg = body["messages"][-1]["content"]
        if "合规审核" in user_msg:
            content = (
                "## 风险总评\n- 风险等级：High\n- 检出极限词与站外引流风险。\n\n"
                "## 风险点与依据\n- 命中「全网第一」「100% 有效」「加微信」。\n\n"
                "## 修改建议\n- 改为「我实测好用的 3 个效率工具」，移除站外引流词。"
            )
        else:
            content = "## 润色建议\n去掉绝对化表述，改成亲身使用体验。\n\n## 改写正文\n这 3 个效率工具帮我每周省下 4 小时。"
        return httpx.Response(200, json={
            "model": "deepseek-chat",
            "choices": [{"message": {"role": "assistant", "content": content}}],
        })

    _mock_httpx_client(monkeypatch, handler)
    llm_env = {"DEEPSEEK_API_KEY": "sk-ds-content-01", "DEEPSEEK_MODEL": "deepseek-chat"}

    polish_res = content_skills.execute_content_skill(
        skill_name="text-polisher",
        content_id=saved["id"],
        stage="polish",
        title=saved["title"],
        body=saved["body"],
        tags=saved["tags"],
        platform="xiaohongshu",
        confirm_ai=True,
        content_store=store,
        llm_env=llm_env,
    )
    assert polish_res["ok"] is True
    assert polish_res["status"] == "succeeded"
    assert polish_res["result"]["engine"]["model"] == "deepseek-chat"
    assert polish_res["run"]["model"] == "deepseek-chat"
    assert "每周省下 4 小时" in polish_res["result"]["markdown"]

    comp_res = content_skills.execute_content_skill(
        skill_name="skill-compliance-review",
        content_id=saved["id"],
        stage="compliance",
        title=saved["title"],
        body=saved["body"],
        tags=saved["tags"],
        platform="xiaohongshu",
        confirm_ai=True,
        content_store=store,
        llm_env=llm_env,
    )
    assert comp_res["ok"] is True
    assert comp_res["degraded"] is False
    assert comp_res["result"]["engine"]["model"] == "deepseek-chat"
    assert "站外引流" in comp_res["result"]["markdown"]

    # 2) 无 API Key：清晰引导「请先在设置中配置大模型 API Key」并保留本地合规规则安全降级
    no_key_comp = content_skills.execute_content_skill(
        skill_name="skill-compliance-review",
        content_id=saved["id"],
        stage="compliance",
        title=saved["title"],
        body=saved["body"],
        tags=saved["tags"],
        platform="xiaohongshu",
        confirm_ai=True,
        content_store=store,
        llm_env={},
    )
    assert no_key_comp["status"] == "degraded"
    assert no_key_comp["degraded"] is True
    assert "请先在设置中配置大模型 API Key" in no_key_comp["degradedReason"]
    assert "第一" in no_key_comp["result"]["markdown"]
    assert "加微信" in no_key_comp["result"]["markdown"]

    # 3) 超时：安全返回 failed 结果，绝不崩溃或挂死
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=request)

    _mock_httpx_client(monkeypatch, timeout_handler)
    timeout_res = content_skills.execute_content_skill(
        skill_name="text-polisher",
        content_id=saved["id"],
        stage="polish",
        title=saved["title"],
        body=saved["body"],
        confirm_ai=True,
        content_store=store,
        llm_env=llm_env,
        timeout=1.0,
    )
    assert timeout_res["ok"] is False
    assert timeout_res["status"] == "failed"
    assert "超时" in timeout_res["error"]


# ---- 5. FastAPI Web 路由端到端：仅配 API Key 即可跑通，完全不依赖 OpenClaw --

def test_web_app_skill_endpoints_run_natively_without_openclaw(tmp_path, monkeypatch):
    import app as web_app

    for key in (
        "FOLLVKIT_DIRECT_API_BASE_URL", "FOLLVKIT_DIRECT_API_MODEL", "FOLLVKIT_DIRECT_API_KEY",
        "FOLLVKIT_CHAT_TRANSPORT", "FOLLVKIT_AGENT_RUNTIME",
        "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL",
        "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY",
        "FOLLVKIT_LLM_API_KEY", "SILICONFLOW_API_KEY",
    ):
        monkeypatch.delenv(key, raising=False)

    env_file = tmp_path / ".env"
    env_file.write_text(
        "FOLLVKIT_CHAT_TRANSPORT=api\n"
        "OPENAI_API_KEY=sk-web-direct-test-key\n"
        "OPENAI_BASE_URL=https://api.deepseek.com/v1\n"
        "OPENAI_MODEL=deepseek-chat\n",
        encoding="utf-8",
    )
    outputs_dir = tmp_path / "outputs"
    outputs_dir.mkdir()
    profiles_dir = tmp_path / "profiles"
    profiles_dir.mkdir()
    managed_dir = tmp_path / "managed_skills"
    managed_dir.mkdir()

    monkeypatch.setenv("FOLLVKIT_SKILLS_DIR", str(managed_dir))
    monkeypatch.setenv("FOLLVKIT_BREAKDOWN_STUDIO_DIR", str(tmp_path / "studio"))
    monkeypatch.setenv("FOLLVKIT_WATCHLIST_DIR", str(tmp_path / "watchlist"))
    monkeypatch.setattr(web_app, "ENV_FILE", env_file)
    monkeypatch.setattr(web_app, "OUTPUTS_DIR", outputs_dir)
    monkeypatch.setattr(web_app, "PROFILES_DIR", profiles_dir)
    monkeypatch.setattr(web_app, "_oc_config_path", lambda: tmp_path / "nonexistent-openclaw.json")

    def forbidden_openclaw(*args, **kwargs):
        raise AssertionError("配置原生大模型 API Key 时绝不应调用 OpenClaw")

    monkeypatch.setattr(web_app, "check_gateway", forbidden_openclaw)
    monkeypatch.setattr(web_app, "openclaw_base_cmd", forbidden_openclaw)
    web_app._studio_reset()
    web_app._watchlist_reset()

    def llm_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={
            "model": "deepseek-chat",
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "## 原生直连结果\n不装 OpenClaw 也完整跑通了 Skill。",
                },
            }],
        })

    _mock_httpx_client(monkeypatch, llm_handler)

    local = "http://localhost:7860"
    try:
        with TestClient(web_app.app, base_url=local, headers={"Origin": local}) as client:
            # 三个入口的能力探测均显示 direct-llm 可用且标明模型名
            stage_resp = client.get("/api/skills/for-stage", params={"stage": "polish"})
            assert stage_resp.status_code == 200
            assert stage_resp.json()["agent"]["available"] is True
            assert stage_resp.json()["agent"]["runtime"] == "direct-llm"
            assert stage_resp.json()["agent"]["model"] == "deepseek-chat"

            bs_caps = client.get("/api/breakdown-studio/capabilities")
            assert bs_caps.status_code == 200
            assert bs_caps.json()["engine"]["agent"]["available"] is True
            assert bs_caps.json()["engine"]["agent"]["model"] == "deepseek-chat"

            wl_caps = client.get("/api/watchlist/capabilities")
            assert wl_caps.status_code == 200
            assert wl_caps.json()["engine"]["agent"]["available"] is True
            assert wl_caps.json()["engine"]["agent"]["model"] == "deepseek-chat"

            # 内容页用 Skill 直接原生调用成功
            run_resp = client.post("/api/skills/run", json={
                "skill_name": "text-polisher",
                "stage": "polish",
                "title": "效率复盘",
                "body": "这是一段待润色的初稿。",
                "platform": "xiaohongshu",
                "confirm_ai": True,
            })
            assert run_resp.status_code == 200
            run_data = run_resp.json()
            assert run_data["ok"] is True
            assert run_data["run"]["model"] == "deepseek-chat"
            assert "不装 OpenClaw 也完整跑通了 Skill" in run_data["result"]["markdown"]

            # 对标账号直接原生调用成功
            acc_id = client.post("/api/watchlist/accounts", json={
                "name": "测试对标号",
                "platform": "小红书",
                "bio": "效率工具分享",
                "fetch": False,
            }).json()["account"]["id"]
            wl_run = client.post("/api/watchlist/analyses", json={
                "accountIds": [acc_id],
                "skill": "skill-competitor-analysis",
                "engine": "agent",
                "authorizeExternal": True,
            })
            assert wl_run.status_code == 200
            wl_data = wl_run.json()
            assert wl_data["engine"] == "agent"
            assert wl_data["model"] == "deepseek-chat"
            assert wl_data["result"]["engine"]["model"] == "deepseek-chat"

            # 清空 .env 且 OpenClaw 离线 → 清晰提示「请先在设置中配置大模型 API Key」
            env_file.write_text("FOLLVKIT_CHAT_TRANSPORT=api\n", encoding="utf-8")
            monkeypatch.setattr(web_app, "check_gateway", lambda: False)
            no_key_stage = client.get("/api/skills/for-stage", params={"stage": "all"})
            assert no_key_stage.status_code == 200
            assert no_key_stage.json()["agent"]["available"] is False
            assert "请先在设置中配置大模型 API Key" in no_key_stage.json()["agent"]["note"]

            # 无原生 Key 但 OpenClaw Gateway 在线 → 兼容走 OpenClaw
            monkeypatch.setattr(web_app, "check_gateway", lambda: True)
            oc_stage = client.get("/api/skills/for-stage", params={"stage": "all"})
            assert oc_stage.status_code == 200
            assert oc_stage.json()["agent"]["available"] is True
            assert oc_stage.json()["agent"]["runtime"] == "openclaw"
    finally:
        web_app._studio_reset()
        web_app._watchlist_reset()
