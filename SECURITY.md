# 安全与隐私说明

FollvKit 是本地优先的内容工作台：用户内容、账号画像、模型 Key 与平台登录态默认保存在本机，不随仓库公开。本页说明数据存放位置、发布门禁与问题报告方式。

## 报告安全问题

- 仓库公开后，请优先通过 GitHub Security Advisories（仓库的 **Security → Report a vulnerability**）私下报告漏洞或凭据泄漏，不要在公开 Issue 中贴出利用细节、密钥、Cookie 或账号信息。
- 如果只能通过 GitHub Issues 联系，请只写非敏感概述（受影响的组件、版本与影响范围），并注明已脱敏；维护者会再约定私下提供细节的方式。
- 报告时请附可复现步骤（脱敏后）、操作系统与版本信息；不要发送真实密钥、真实账号数据、浏览器 profile 或完整请求头/抓包。
- 如发现密钥或 token 已泄漏，请立即在对应服务商处撤销并轮换该凭据，再做清理。

## 本地数据存放

- **用户内容**：`outputs/`、`output/`、`输出/` 存放内容项目、素材、中间产物和导出包，属于本机用户数据；不要提交、打包分享或公开贴出。
- **账号画像与配置**：`profiles/<名字>/` 存放账号定位、受众、偏好与记忆；`.env` 和其他本机配置存放模型与平台相关设置。二者都不要提交或分享。
- **浏览器登录态**：平台登录后的浏览器 profile 保存在 `~/.follvkit-browser-profiles`（可用 CLI 参数覆盖根目录），Cookie 与登录状态只留在本机；不要复制、提交或传递这些目录。
- **Agent 状态**：OpenClaw 的 `follvkit` profile 状态目录为 `~/.openclaw-follvkit`，同样属于本机数据；其它 Agent 底座（Codex / OpenCode / Hermes / DeepSeek Harness 等）的凭证和会话由各自工具管理，FollvKit 不会复制其默认 profile 凭证。

## 模型 Key 与仓库卫生

- 模型 API Key 保存在本机配置（项目 `.env` 或 Web「设置 → 模型配置」写入的本机配置），不会上传到 FollvKit 自己的服务器，也不应入库或写进 Issue、截图与日志。
- 配置模型后，调用模型请求时 Key 会发往你在设置中指定的模型服务地址；请只配置可信的服务端点，并注意代理与自定义网关的日志留存。
- 仓库提供占位模板 `.env.example`（仅示例键名与占位值）；复制为 `.env` 后填写自己的真实值，`.env` 不应提交。
- 仓库 `.gitignore` 已忽略：`.env` 与 `.env.*`（保留 `.env.example`）、`outputs/**`（保留目录占位）、`/profiles/*`（保留 `_template`）、`config/trend-sources.json`、`config/trend-scripts.json`、`config/trend-collectors/`、`config/*.json.lock`，以及 `cookies.json`、`*.jsonl`、`*.pem`、`*.key`、`*.p12`、`*.pfx` 和微信发布器用户凭证配置 `skills/builtin/skill-wechat-publisher/wechat-publisher.yaml`。
- 注意 `.gitignore` 目前按具体文件名/目录忽略上述 `config/trend-*` 条目，并没有通用的 `config/trend-*` 通配规则；新增其他可能含私有端点或凭据的本机配置时，请先补充忽略规则再写入。
- 不要提交密钥、token、Cookie、个人数据或真实用户素材；若发现仓库中已泄漏凭据，请按上文私下报告并立即轮换。

## 发布与账号操作

- 发布类技能保持门禁语义：先预览与发布前检查，真实发布需要用户确认；不要在未确认的情况下代用户批量发布。
- Web 发布中心提供「自动发布 / 人工审核发布」两条路径，默认保留自动发布流程；如需在 Web 后端禁用自动提交、仅保留人工审核与复制/导出，可在本机 `.env` 配置 `FOLLVKIT_PUBLISH_MODE=manual`。该配置控制 Web 发布流程与任务指令，不是操作系统沙箱，独立 CLI 发布脚本仍需自行确认。
- 发布到平台前请人工核对平台规则、内容与素材授权；扫码、验证码、手机绑定等平台验证由账号本人完成。小红书等平台可能触发风控，建议使用预览与发布前检查并由人工确认。
- 本地 Web 默认运行在 `http://localhost:7860`，没有面向公网认证的设计；不要把它直接暴露到公网。远程使用时请通过 SSH 端口转发并保持访问控制。

## 支持版本

FollvKit 仍是早期项目，安全修复按 best-effort 原则处理最新代码与当前版本，不提供 SLA 或长期维护分支承诺。升级前请备份自己的 `.env`、`outputs/` 与 `profiles/`。

---

## English summary

- FollvKit is local-first: user content (`outputs/`), profiles (`profiles/`), `.env`/model keys, and browser login state (`~/.follvkit-browser-profiles`) stay on your machine and should never be committed or shared.
- Model keys stay in local configuration and are only sent to the model endpoint you configure; `.env.example` contains placeholders only. `.gitignore` covers `.env`, `outputs/**`, `/profiles/*`, `config/trend-sources.json`, `config/trend-scripts.json`, `config/trend-collectors/`, `config/*.json.lock`, and credential files.
- Publishing keeps preflight/preview and explicit user confirmation; use `FOLLVKIT_PUBLISH_MODE=manual` to disable automatic Web submission. Do not expose the local Web UI to the public internet.
- Report vulnerabilities or leaked credentials privately via GitHub Security Advisories (or a non-sensitive Issue asking for a private channel). Do not post keys, cookies, or personal data. Security support is best-effort with no SLA for this early-stage project.
