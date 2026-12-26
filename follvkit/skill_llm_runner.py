"""统一原生大模型 Skill 执行器（Direct LLM Runner · RI-029）。

设计目标：
- 去 OpenClaw 强依赖：用户仅需在 FollvKit 设置中配置主流大模型 API Key
  （支持 OpenAI 兼容协议如 OpenAI / DeepSeek / OpenRouter / 硅基流动 / 自定义直连，
  以及 Anthropic Messages 协议），即可直接原生执行全部 Skill，无需安装或启动 OpenClaw。
- 优雅优先级与降级策略：
  1. 已配置原生模型 API Key → 直接原生调用模型执行 Skill，并在结果中标明模型名称；
  2. 未配置原生 Key 但 OpenClaw Gateway 在线（或已启用其它已安装 CLI 底座）→ 兼容走对应底座；
  3. 两者均未配置 → 清晰提示「请先在设置中配置大模型 API Key」并保留安全降级，绝不挂死或崩溃。
- 安全边界：绝不在日志、异常或返回体中泄露 API Key；禁止跟随 HTTP 重定向以防凭据泄露；
  回环地址绕过系统 HTTP 代理；所有网络调用强制有限超时。
"""
from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
import re
from typing import Any, Callable, Mapping
from urllib.parse import urlsplit

import httpx

from follvkit.direct_api import read_settings
from follvkit.model_config import api_headers

DEFAULT_SKILL_LLM_TIMEOUT = 60.0
DEFAULT_SYSTEM_PROMPT = (
    "你是 FollvKit 的原生 Skill 执行引擎。请严格遵循用户提示中的 Skill 指导说明与输出格式要求，"
    "仅基于提供的材料、稿件、对标账号资料或画像作答，不得编造不存在的原文、评论或数据。"
)
NO_KEY_GUIDANCE = (
    "请先在设置中配置大模型 API Key（支持 OpenAI / DeepSeek / OpenRouter / 硅基流动 / Anthropic 等，"
    "无需安装 OpenClaw），或启动 OpenClaw Gateway。"
)

_PLACEHOLDER_RE = re.compile(
    r"replace_me|your[-_]?api[-_]?key|^xxx$|^\.{3}$|^<.*>$|^sk-xxx|^sk-placeholder|changeme|^example$",
    re.I,
)
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_AGENT_ERROR_PREFIXES = ("❌", "⏱️", "⏳", "（无输出）")


class DirectLLMError(RuntimeError):
    """用户可读且不含敏感凭据的原生 LLM 调用错误。"""

    def __init__(self, message: str, *, code: str = "llm_error", status_code: int = 0) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code


@dataclass(frozen=True)
class LLMProviderConfig:
    """已解析的原生大模型直连配置。"""

    provider: str
    protocol: str  # "openai" | "anthropic"
    base_url: str
    api_key: str
    model: str
    source: str
    extra_headers: dict[str, str] = field(default_factory=dict)

    @property
    def is_loopback(self) -> bool:
        try:
            host = (urlsplit(self.base_url).hostname or "").lower()
            return host in _LOOPBACK_HOSTS
        except ValueError:
            return False


def is_valid_api_key(value: str | None) -> bool:
    """非空、无空白且非占位符才视为有效 API Key。"""
    key = (value or "").strip()
    if not key or any(ch.isspace() for ch in key):
        return False
    return not bool(_PLACEHOLDER_RE.search(key))


def is_valid_base_url(url: str | None) -> bool:
    """校验 http(s)://host 地址，禁止内嵌凭据、控制字符与空白。"""
    raw = (url or "").strip()
    if not raw or any(ch.isspace() or ord(ch) < 32 for ch in raw):
        return False
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return False
    return (
        parsed.scheme in ("http", "https")
        and bool(parsed.hostname)
        and parsed.port != 0
        and not parsed.username
        and not parsed.password
        and not parsed.query
        and not parsed.fragment
    )


def _is_loopback_url(url: str) -> bool:
    try:
        return (urlsplit(url).hostname or "").lower() in _LOOPBACK_HOSTS
    except ValueError:
        return False


def _strip_provider_prefix(model: str, provider: str) -> str:
    clean = (model or "").strip()
    if not clean:
        return ""
    prefix = f"{provider}/"
    if clean.lower().startswith(prefix.lower()):
        return clean[len(prefix):].strip()
    return clean


def _scrub_secret(text: str, secret: str) -> str:
    out = str(text or "")
    key = (secret or "").strip()
    if len(key) >= 6:
        out = out.replace(key, "***")
    out = re.sub(r"(sk-[A-Za-z0-9_-]{8,})", "sk-***", out)
    return out


def _read_openclaw_config(config_path: Path | None) -> dict[str, Any]:
    if config_path is None or not config_path.is_file():
        return {}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _openclaw_primary(config_data: dict[str, Any]) -> tuple[str, str]:
    """解析 openclaw.json 中的主模型 (provider, model_id)。"""
    agents = config_data.get("agents")
    if not isinstance(agents, dict):
        return "", ""
    ref = ((agents.get("defaults") or {}).get("model") or {}) if isinstance(agents.get("defaults"), dict) else {}
    primary = ref.get("primary", "") if isinstance(ref, dict) else ref
    if not isinstance(primary, str) or "/" not in primary:
        return "", ""
    provider, model_id = primary.split("/", 1)
    return provider.strip().lower(), model_id.strip()


def _normalize_settings(
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
) -> dict[str, str]:
    if env is not None:
        return {str(k): str(v) for k, v in env.items() if v is not None}
    return read_settings(env_file)


def _infer_openai_default_model(base_url: str) -> str:
    lower = base_url.lower()
    if "deepseek" in lower:
        return "deepseek-chat"
    if "siliconflow" in lower:
        return "deepseek-ai/DeepSeek-V3"
    if "openrouter" in lower:
        return "openai/gpt-4o-mini"
    if "moonshot" in lower:
        return "moonshot-v1-8k"
    if "dashscope" in lower or "aliyuncs" in lower:
        return "qwen-plus"
    if "bigmodel" in lower:
        return "glm-4-flash"
    return "gpt-4o-mini"


def resolve_all_llm_configs(
    *,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
    openclaw_config_path: Path | None = None,
    preferred_slot: str = "",
) -> list[LLMProviderConfig]:
    """按优先级解析全部可用的原生大模型配置。"""
    settings = _normalize_settings(env=env, env_file=env_file)
    oc_data = _read_openclaw_config(openclaw_config_path)
    primary_provider, primary_model = _openclaw_primary(oc_data)

    candidates: list[LLMProviderConfig] = []

    def _add(cfg: LLMProviderConfig) -> None:
        if any(existing.provider == cfg.provider and existing.base_url == cfg.base_url for existing in candidates):
            return
        candidates.append(cfg)

    # 1. FOLLVKIT_DIRECT_API_*（FollvKit 原生直连配置；本地回环网关允许无 Key）
    direct_base = settings.get("FOLLVKIT_DIRECT_API_BASE_URL", "").strip().rstrip("/")
    direct_model = settings.get("FOLLVKIT_DIRECT_API_MODEL", "").strip()
    direct_key = settings.get("FOLLVKIT_DIRECT_API_KEY", "").strip()
    if is_valid_base_url(direct_base) and direct_model and not any(c in direct_model for c in "\r\n"):
        if is_valid_api_key(direct_key) or (not direct_key and _is_loopback_url(direct_base)):
            _add(LLMProviderConfig(
                provider="direct-api",
                protocol="openai",
                base_url=direct_base,
                api_key=direct_key,
                model=direct_model,
                source="FOLLVKIT_DIRECT_API_*",
            ))

    # 2. OPENAI_API_KEY（支持官方 OpenAI / DeepSeek / OpenRouter / 硅基流动 / 任意 OpenAI 兼容端点）
    openai_key = settings.get("OPENAI_API_KEY", "").strip()
    if is_valid_api_key(openai_key):
        openai_base = settings.get("OPENAI_BASE_URL", "").strip().rstrip("/") or "https://api.openai.com/v1"
        if is_valid_base_url(openai_base):
            openai_model = _strip_provider_prefix(
                settings.get("OPENAI_MODEL", "").strip(), "openai",
            ) or _infer_openai_default_model(openai_base)
            provider_name = "deepseek" if "deepseek" in openai_base.lower() else "openai"
            _add(LLMProviderConfig(
                provider=provider_name,
                protocol="openai",
                base_url=openai_base,
                api_key=openai_key,
                model=openai_model,
                source="OPENAI_API_KEY",
            ))

    # 3. DEEPSEEK_API_KEY
    ds_key = settings.get("DEEPSEEK_API_KEY", "").strip()
    if is_valid_api_key(ds_key):
        ds_base = settings.get("DEEPSEEK_BASE_URL", "").strip().rstrip("/") or "https://api.deepseek.com/v1"
        if is_valid_base_url(ds_base):
            ds_model = _strip_provider_prefix(
                settings.get("DEEPSEEK_MODEL", "").strip(), "deepseek",
            ) or "deepseek-chat"
            _add(LLMProviderConfig(
                provider="deepseek",
                protocol="openai",
                base_url=ds_base,
                api_key=ds_key,
                model=ds_model,
                source="DEEPSEEK_API_KEY",
            ))

    # 4. OPENROUTER_API_KEY
    or_key = settings.get("OPENROUTER_API_KEY", "").strip()
    if is_valid_api_key(or_key):
        or_base = settings.get("OPENROUTER_BASE_URL", "").strip().rstrip("/") or "https://openrouter.ai/api/v1"
        if is_valid_base_url(or_base):
            or_model = settings.get("OPENROUTER_MODEL", "").strip() or "openai/gpt-4o-mini"
            _add(LLMProviderConfig(
                provider="openrouter",
                protocol="openai",
                base_url=or_base,
                api_key=or_key,
                model=or_model,
                source="OPENROUTER_API_KEY",
            ))

    # 5. ANTHROPIC_API_KEY（Anthropic Messages 协议）
    ant_key = settings.get("ANTHROPIC_API_KEY", "").strip()
    if is_valid_api_key(ant_key):
        ant_base = settings.get("ANTHROPIC_BASE_URL", "").strip().rstrip("/") or "https://api.anthropic.com"
        if is_valid_base_url(ant_base):
            ant_model = _strip_provider_prefix(
                settings.get("ANTHROPIC_MODEL", "").strip()
                or settings.get("CLAUDE_MODEL", "").strip(),
                "anthropic",
            ) or "claude-sonnet-4-6"
            _add(LLMProviderConfig(
                provider="anthropic",
                protocol="anthropic",
                base_url=ant_base,
                api_key=ant_key,
                model=ant_model,
                source="ANTHROPIC_API_KEY",
            ))

    # 6. FOLLVKIT_LLM_API_KEY + FOLLVKIT_LLM_BASE_URL（中转站，支持 OpenAI / Anthropic）
    relay_key = settings.get("FOLLVKIT_LLM_API_KEY", "").strip()
    relay_base = settings.get("FOLLVKIT_LLM_BASE_URL", "").strip().rstrip("/")
    if is_valid_api_key(relay_key) and is_valid_base_url(relay_base):
        raw_model = (
            settings.get("FOLLVKIT_LLM_MODEL", "").strip()
            or settings.get("CLAUDE_MODEL", "").strip()
            or settings.get("OPENAI_MODEL", "").strip()
            or "deepseek-chat"
        )
        explicit_proto = settings.get("FOLLVKIT_LLM_PROTOCOL", "").strip().lower()
        if explicit_proto in ("openai", "anthropic"):
            proto = explicit_proto
        elif "claude" in raw_model.lower() or raw_model.lower().startswith("anthropic/"):
            proto = "anthropic"
        else:
            proto = "openai"
        model_id = _strip_provider_prefix(raw_model, "anthropic") if proto == "anthropic" else raw_model
        extra: dict[str, str] = {}
        if proto == "anthropic":
            header_name = settings.get("FOLLVKIT_LLM_API_KEY_HEADER", "").strip()
            header_prefix = settings.get("FOLLVKIT_LLM_API_KEY_PREFIX", "").strip()
            ant_version = settings.get("FOLLVKIT_LLM_ANTHROPIC_VERSION", "2023-06-01").strip()
            try:
                if header_name:
                    extra = api_headers(relay_key, header_name, header_prefix, ant_version)
                elif ant_version:
                    extra = {"anthropic-version": ant_version}
            except ValueError:
                extra = {}
        _add(LLMProviderConfig(
            provider="relay",
            protocol=proto,
            base_url=relay_base,
            api_key=relay_key,
            model=model_id,
            source="FOLLVKIT_LLM_API_KEY",
            extra_headers=extra,
        ))

    # 7. SILICONFLOW_API_KEY（硅基流动 OpenAI 兼容）
    sf_key = settings.get("SILICONFLOW_API_KEY", "").strip()
    if is_valid_api_key(sf_key):
        sf_base = settings.get("SILICONFLOW_BASE_URL", "").strip().rstrip("/") or "https://api.siliconflow.cn/v1"
        if is_valid_base_url(sf_base):
            sf_model = settings.get("SILICONFLOW_MODEL", "").strip() or "deepseek-ai/DeepSeek-V3"
            _add(LLMProviderConfig(
                provider="siliconflow",
                protocol="openai",
                base_url=sf_base,
                api_key=sf_key,
                model=sf_model,
                source="SILICONFLOW_API_KEY",
            ))

    # 8. 自定义供应商（openclaw.json models.providers.*，无需 OpenClaw 运行也能直连上游）
    providers = ((oc_data.get("models") or {}).get("providers") or {}) if isinstance(oc_data.get("models"), dict) else {}
    if isinstance(providers, dict):
        for pkey, entry in providers.items():
            if not isinstance(entry, dict):
                continue
            base = str(entry.get("baseUrl") or "").strip().rstrip("/")
            key = str(entry.get("apiKey") or "").strip()
            if not is_valid_base_url(base) or not is_valid_api_key(key):
                continue
            # 跳过依赖本地 8890 模型网关的占位地址
            if base.startswith("http://127.0.0.1:8890"):
                continue
            models_list = entry.get("models") if isinstance(entry.get("models"), list) else []
            first_model = (
                str(models_list[0].get("id") or "").strip()
                if models_list and isinstance(models_list[0], dict)
                else ""
            )
            model_id = (
                primary_model if (pkey.lower() == primary_provider and primary_model)
                else first_model
            )
            if not model_id:
                continue
            proto = "anthropic" if str(entry.get("api") or "").strip().lower() == "anthropic-messages" else "openai"
            _add(LLMProviderConfig(
                provider=str(pkey).strip(),
                protocol=proto,
                base_url=base,
                api_key=key,
                model=model_id,
                source=f"openclaw.json:{pkey}",
            ))

    if not candidates:
        return []

    # 排序微调：
    # - 显式 API 直连模式优先 direct-api；
    # - 否则若用户在设置里选定了主模型（primary_provider），优先把该主模型排到第一位。
    want = (preferred_slot or "").strip().lower()
    if want:
        candidates.sort(key=lambda c: 0 if c.provider.lower() == want else 1)
    elif primary_provider:
        def _primary_rank(cfg: LLMProviderConfig) -> int:
            if cfg.provider.lower() == primary_provider:
                return 0
            if primary_provider == "openai" and cfg.source == "OPENAI_API_KEY":
                return 0
            if primary_provider == "anthropic" and cfg.provider in ("anthropic", "relay"):
                return 0
            return 1
        candidates.sort(key=_primary_rank)

    return candidates


def resolve_llm_config(
    *,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
    openclaw_config_path: Path | None = None,
    preferred_slot: str = "",
) -> LLMProviderConfig | None:
    """返回首选的原生大模型直连配置；未配置有效 API Key 时返回 None。"""
    configs = resolve_all_llm_configs(
        env=env,
        env_file=env_file,
        openclaw_config_path=openclaw_config_path,
        preferred_slot=preferred_slot,
    )
    return configs[0] if configs else None


def _extract_openai_text(data: dict[str, Any]) -> str:
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        raise DirectLLMError("模型响应缺少 choices 字段", code="invalid_response")
    first = choices[0]
    if not isinstance(first, dict):
        raise DirectLLMError("模型响应格式无效", code="invalid_response")
    message = first.get("message")
    if not isinstance(message, dict):
        # 兼容部分旧式 text 字段
        text = first.get("text")
        if isinstance(text, str) and text.strip():
            return text.strip()
        raise DirectLLMError("模型响应缺少 message 内容", code="invalid_response")
    content = message.get("content")
    if isinstance(content, str) and content.strip():
        return content.strip()
    if isinstance(content, list):
        parts = [
            str(item.get("text") or "")
            for item in content
            if isinstance(item, dict) and item.get("type") in (None, "text", "output_text")
        ]
        joined = "".join(parts).strip()
        if joined:
            return joined
    raise DirectLLMError("模型返回为空，请检查模型配置或重试", code="empty_response")


def _extract_anthropic_text(data: dict[str, Any]) -> str:
    content = data.get("content")
    if isinstance(content, list):
        parts = [
            str(block.get("text") or "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        joined = "\n".join(p for p in parts if p).strip()
        if joined:
            return joined
    if isinstance(content, str) and content.strip():
        return content.strip()
    raise DirectLLMError("Anthropic 模型返回为空，请检查模型配置或重试", code="empty_response")


def _extract_error_detail(response: httpx.Response, secret: str) -> str:
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                return _scrub_secret(str(err["message"])[:200], secret)
            if isinstance(err, str) and err:
                return _scrub_secret(err[:200], secret)
            if isinstance(payload.get("message"), str):
                return _scrub_secret(payload["message"][:200], secret)
    except ValueError:
        pass
    return ""


def call_llm(
    config: LLMProviderConfig,
    *,
    prompt: str,
    system_prompt: str = DEFAULT_SYSTEM_PROMPT,
    timeout: float = DEFAULT_SKILL_LLM_TIMEOUT,
    max_tokens: int | None = None,
    temperature: float | None = None,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """直接调用配置好的原生大模型 API（支持 OpenAI 兼容与 Anthropic Messages）。"""
    effective_timeout = max(0.05, float(timeout or DEFAULT_SKILL_LLM_TIMEOUT))
    base = config.base_url.rstrip("/")

    if config.protocol == "anthropic":
        if base.endswith("/messages"):
            url = base
        elif base.endswith("/v1"):
            url = f"{base}/messages"
        else:
            url = f"{base}/v1/messages"
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
        }
        if config.extra_headers:
            headers.update(config.extra_headers)
        elif config.api_key:
            headers["x-api-key"] = config.api_key
        body: dict[str, Any] = {
            "model": config.model,
            "max_tokens": int(max_tokens or 4096),
            "system": system_prompt,
            "messages": [{"role": "user", "content": prompt}],
        }
        if temperature is not None:
            body["temperature"] = temperature
    else:
        url = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        headers = {"Content-Type": "application/json"}
        if config.api_key:
            headers["Authorization"] = f"Bearer {config.api_key}"
        if config.extra_headers:
            headers.update(config.extra_headers)
        body = {
            "model": config.model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
            "stream": False,
        }
        if max_tokens is not None:
            body["max_tokens"] = int(max_tokens)
        if temperature is not None:
            body["temperature"] = temperature

    def _send(client: httpx.Client) -> httpx.Response:
        return client.post(url, json=body, headers=headers)

    try:
        if http_client is not None:
            response = _send(http_client)
        else:
            with httpx.Client(
                trust_env=not config.is_loopback,
                follow_redirects=False,
                timeout=httpx.Timeout(effective_timeout, connect=min(15.0, effective_timeout)),
            ) as client:
                response = _send(client)
    except httpx.TimeoutException as exc:
        raise DirectLLMError(
            f"模型 API 请求超时（超过 {effective_timeout:g} 秒未响应），请检查网络或稍后重试",
            code="timeout",
        ) from exc
    except httpx.HTTPError as exc:
        raise DirectLLMError(
            f"无法连接模型 API（{_scrub_secret(type(exc).__name__, config.api_key)}），请检查 Base URL 与网络配置",
            code="network_error",
        ) from exc

    if response.status_code != 200:
        detail = _extract_error_detail(response, config.api_key)
        suffix = f"：{detail}" if detail else ""
        if response.status_code in (401, 403):
            raise DirectLLMError(
                f"模型 API 鉴权失败（HTTP {response.status_code}），请检查 API Key 是否有效{suffix}",
                code="auth_error",
                status_code=response.status_code,
            )
        raise DirectLLMError(
            f"模型 API 返回 HTTP {response.status_code}{suffix}",
            code="http_error",
            status_code=response.status_code,
        )

    try:
        data = response.json()
    except ValueError as exc:
        raise DirectLLMError("模型 API 返回了无法解析的 JSON 响应", code="invalid_response") from exc

    if not isinstance(data, dict):
        raise DirectLLMError("模型 API 返回结构无效", code="invalid_response")
    if data.get("error"):
        err = data["error"]
        msg = err.get("message") if isinstance(err, dict) else str(err)
        raise DirectLLMError(
            f"模型 API 返回错误：{_scrub_secret(str(msg)[:200], config.api_key)}",
            code="api_error",
        )

    text = _extract_anthropic_text(data) if config.protocol == "anthropic" else _extract_openai_text(data)
    actual_model = str(data.get("model") or config.model).strip() or config.model
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    return {
        "text": text,
        "model": actual_model,
        "provider": config.provider,
        "protocol": config.protocol,
        "usage": usage,
    }


def is_error_sentinel(text: str | None) -> bool:
    raw = str(text or "").strip()
    return not raw or any(raw.startswith(prefix) for prefix in _AGENT_ERROR_PREFIXES)


def resolve_skill_runtime(
    *,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
    openclaw_config_path: Path | None = None,
    harness_runtime: str = "",
    harness_model: str = "",
    harness_installed: bool = False,
    openclaw_gateway_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """统一的 Skill 执行运行时解析（RI-029 优先级与降级策略）：

    1. 已配置原生模型 API Key → 直接原生调用模型执行 Skill（无需安装或启动 OpenClaw）；
    2. 未配置原生 Key 时：
       - 若选择了已安装的原生 CLI 底座（codex/dsh/opencode/acp/hermes）→ 兼容走该底座；
       - 若 OpenClaw Gateway 在线 → 兼容走 OpenClaw；
    3. 两者均未配置 → 返回清晰的「请先在设置中配置大模型 API Key」引导并保留安全降级。
    """
    runtime_norm = (harness_runtime or "").strip().lower()
    preferred = "direct-api" if runtime_norm == "api" else ""
    direct_cfg = resolve_llm_config(
        env=env,
        env_file=env_file,
        openclaw_config_path=openclaw_config_path,
        preferred_slot=preferred,
    )
    if direct_cfg is not None:
        return {
            "available": True,
            "mode": "direct-llm",
            "runtime": "direct-llm",
            "provider": direct_cfg.provider,
            "protocol": direct_cfg.protocol,
            "model": direct_cfg.model,
            "source": direct_cfg.source,
            "note": (
                f"已配置原生大模型 API Key（{direct_cfg.provider} / {direct_cfg.model}），"
                "将直接原生调用模型执行 Skill，无需安装或启动 OpenClaw。"
            ),
        }

    # Priority 2a: 非 OpenClaw 的已安装原生 CLI 底座（codex / dsh / opencode / acp / hermes）
    if runtime_norm in {"codex", "dsh", "opencode", "acp", "hermes"} and harness_installed:
        return {
            "available": True,
            "mode": "harness",
            "runtime": runtime_norm,
            "provider": runtime_norm,
            "protocol": "cli",
            "model": harness_model or "原生默认模型",
            "source": f"harness:{runtime_norm}",
            "note": f"将通过已安装的 {runtime_norm} 底座执行 Skill（产生模型用量，需用户确认）。",
        }

    # Priority 2b: 未配置原生 Key，但 OpenClaw Gateway 在线 → 兼容走 OpenClaw
    if openclaw_gateway_check is not None:
        try:
            gateway_online = bool(openclaw_gateway_check())
        except Exception:  # noqa: BLE001
            gateway_online = False
        if gateway_online:
            return {
                "available": True,
                "mode": "openclaw",
                "runtime": "openclaw",
                "provider": "openclaw",
                "protocol": "openclaw",
                "model": harness_model or "OpenClaw 默认模型",
                "source": "openclaw:gateway",
                "note": "未检测到原生大模型 API Key，将兼容通过在线的 OpenClaw Gateway 执行 Skill（产生模型用量，需用户确认）。",
            }

    # Priority 3: 两者均未配置 → 清晰引导配置 API Key，保留安全降级
    return {
        "available": False,
        "mode": "none",
        "runtime": "未配置",
        "provider": "",
        "protocol": "",
        "model": "未配置",
        "source": "",
        "note": NO_KEY_GUIDANCE,
    }


def make_direct_runner(
    *,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
    openclaw_config_path: Path | None = None,
    preferred_slot: str = "",
    system_prompt: str = DEFAULT_SYSTEM_PROMPT,
    timeout: float = DEFAULT_SKILL_LLM_TIMEOUT,
    http_client: httpx.Client | None = None,
    fallback_runner: Callable[..., str] | None = None,
    openclaw_gateway_check: Callable[[], bool] | None = None,
) -> tuple[Callable[[], dict[str, Any]], Callable[..., str]]:
    """构造一对可直接注入 StudioService / WatchlistService / content_skills 的 (agent_info, agent_runner)。"""

    def _info() -> dict[str, Any]:
        return resolve_skill_runtime(
            env=env,
            env_file=env_file,
            openclaw_config_path=openclaw_config_path,
            harness_runtime="api" if preferred_slot == "direct-api" else "",
            openclaw_gateway_check=openclaw_gateway_check,
        )

    def _runner(
        prompt: str,
        session_id: str | None = None,
        usage_context: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> str:
        cfg = resolve_llm_config(
            env=env,
            env_file=env_file,
            openclaw_config_path=openclaw_config_path,
            preferred_slot=preferred_slot,
        )
        effective_timeout = float(kwargs.get("timeout") or timeout)
        if cfg is not None:
            res = call_llm(
                cfg,
                prompt=prompt,
                system_prompt=str(kwargs.get("system_prompt") or system_prompt),
                timeout=effective_timeout,
                http_client=http_client,
            )
            return res["text"]
        if fallback_runner is not None and openclaw_gateway_check is not None and openclaw_gateway_check():
            return fallback_runner(prompt, session_id=session_id, usage_context=usage_context)
        raise DirectLLMError(NO_KEY_GUIDANCE, code="not_configured")

    return _info, _runner
