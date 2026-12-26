<p align="center">
  ⚠️ <strong>项目还在优化中，不能直接使用。</strong>
</p>

<p align="center">
  <img src="assets/readme/brand.png#gh-light-mode-only" width="640" alt="FollvKit">
  <img src="assets/readme/brand-dark.png#gh-dark-mode-only" width="640" alt="FollvKit">
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README_EN.md">English</a> · <a href="README_JA.md">日本語</a>
</p>

<p align="center">
  面向个人社交媒体创作者的本地 AI 内容工作台<br>
  从一个想法开始，完成发现、策划、创作、发布与复盘。
</p>

<p align="center">
  基于 <a href="https://github.com/ZJU-REAL/Easel">ZJU-REAL/Easel</a>（Apache-2.0）二次开发，与上游团队不存在隶属关系<br>
  上游来源与版权见 <a href="docs/UPSTREAM-NOTICES.md">docs/UPSTREAM-NOTICES.md</a> · 克隆与安装见下方「快速开始」
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Agent-OpenClaw%20%7C%20Codex%20%7C%20OpenCode-111827?style=flat-square" alt="Agent 底座：OpenClaw、Codex、OpenCode">
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.10+">
  <a href="docs/skill-function-mapping.md"><img src="https://img.shields.io/badge/Skills-100%2B-0F9D8A?style=flat-square" alt="100+ Skills"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2EA44F?style=flat-square" alt="License: Apache 2.0"></a>
</p>


## 🎨 FollvKit 是什么

FollvKit 是面向个人社交媒体创作者与一人团队的本地 AI 内容工作台。它把 OpenClaw 等 Agent 底座、账号画像、内容技能和真实的媒体工具接在一起，覆盖 **发现 → 策划 → 创作 → 发布 → 复盘（归因）** 五段工作流，并支持多平台发布。你不需要学习提示词工程：把想法和目标交给 Agent，它会调用技能与工具把内容真正做出来，并按项目归档。

它更像一个会记住你的内容搭档：了解你的账号定位、受众、风格、平台限制和历史表现，从热点发现一直陪你做到发布，再把结果带回下一次创作。当前支持 OpenClaw、Codex、OpenCode、DeepSeek Harness、Hermes 与通用 ACP 等 Agent 底座；技能库提供 **100+ 内置与共享技能**（其中 **62 个默认启用**）；发布能力覆盖小红书、抖音、快手、知乎、B 站、微信视频号、微信公众号、推特 X、掘金、今日头条十个平台。

**给谁用**：个人创作者、一人团队，以及希望把选题、制作、发布和复盘串成一条工作流，而不是把时间花在拼接工具和学习 prompt 上的人。

**本地优先**：内容项目、素材与账号画像保存在本地项目目录（`outputs/`、`profiles/`），模型 API Key 优先保存在本地 `.env` 或 Web 设置中，不随仓库公开。

> 下方界面预览来自 FollvKit 实际运行界面，由隔离副本与合成演示数据生成，不含真实账号、密钥或私人内容。

FollvKit 围绕五个连续工作流展开：**发现**适合账号的热点与机会，**策划**选题、标题、脚本和排期，
**创作**图文、音频与视频内容，**发布**经过检查和平台适配的成品到对应平台，再通过**归因**分析表现并把有效经验沉淀回账号画像。

#### 📌 使用提示与研究愿景

> - **推荐使用 Web 前端**：前端提供完整的会话、素材、账号、画像、内容库和发布管理能力，体验和功能比单独使用 CLI 更全面，也是我们推荐的使用方式；部分终端专有的显示问题见[已知问题](docs/known-issues.md)。
> - **谨慎自动发布到小红书**：小红书平台可能检测自动化操作，存在验证、限流或账号风控风险；建议使用预览与发布前检查，并由用户确认后手动发布，其他平台正常。
> - **从研究走向真实生活**：FollvKit 是将研究成果应用到真实社媒创作场景的一次实践。后续会继续研究 AI 在社媒场景中的社交智能，让 Agent 更好地理解创作者、受众与真实互动。

## ✨ 为什么是 FollvKit

- **一个 Agent 贯穿完整链路**：发现热点、评估选题、规划日历、生成文案与视觉、制作视频、发布和归因在同一个工作流中完成。
- **画像驱动，而不是一次性生成**：每个账号有独立的定位、风格、受众、平台、偏好和记忆，输出会越来越贴合真实账号。
- **技能是真执行，不是功能清单**：图片、卡片、配音、字幕、剪辑和发布等启用技能都配有可运行脚本，成品写入 `outputs/`。
- **一份素材，多种平台形态**：同一主题可以改写成小红书卡片、短视频、知乎长文或短帖，并遵循不同平台的格式和字数要求。
- **项目化保存产物**：内容、素材、中间文件和元数据按项目归档，后续修改、重试和发布不会散落在聊天记录里。
- **真实发布与复盘闭环**：支持小红书、抖音、快手、知乎、B 站、微信视频号、微信公众号、推特 X、掘金、今日头条十个平台的登录、适配和发布，并可回收账号数据。

## 🧭 五层内容工作流

1. **发现**：聚合热榜、行业新闻、竞品动态和用户讨论，筛选真正适合账号的机会。
2. **策划**：把机会变成选题、标题、脚本和内容矩阵，写入内容日历。
3. **创作**：生成文案、卡片、海报、信息图、音频、视频等可发布素材。
4. **发布**：按平台适配标题、正文、画幅和媒体要求，执行发布前检查并发送到已登录账号。
5. **归因**：读取播放、互动、评论和内容表现，把有效结构和偏好沉淀回账号画像。

## 🧰 已经落地的能力

| 能力层 | 已实现功能 |
|---|---|
| **发现** | 全网热榜与近 30 天深度调研、竞品账号分析、节日与事件日历、账号诊断与定位分析 |
| **策划** | 账号入驻、受众画像、人设与声音画像、内容策略、选题矩阵与选题评分、热点结合、标题与 Hook、长文大纲、内容日历与月度排期、跨平台复用 |
| **文字与视觉** | 社媒文案、小红书笔记、视频脚本、营销文案、公众号写作与排版、润色与去 AI 感、金句卡、小红书知识卡、海报、信息图、Meme、AI 生图、图片编辑、去背景、素材管理与知识库入库 |
| **音频与视频** | 文字转语音配音、音频剪辑、自动字幕、视频脚本、AI 视频、一键短视频、视频剪辑、高光切片、视频转图文 |
| **发布与归因** | 发布前合规审核、人设一致性检查、SEO 优化、多平台与跨平台发布（小红书、抖音、快手、知乎、B 站、微信视频号、微信公众号、推特 X、掘金、今日头条）、评论互动、发布记录与内容日历、账号数据与趋势、帖子评分、内容与月度复盘、画像记忆 |

> 技能库当前在 `skills/` 中提供 100+ 内置与共享技能，其中 62 个默认启用；停用技能保留用于按需启用，完整列表见 [skills/CATALOG.md](skills/CATALOG.md) 与[能力地图](docs/skill-function-mapping.md)。

## 🖥️ 界面预览

以下截图来自 FollvKit 工作台的实际运行界面，使用隔离副本与合成演示数据生成，不含真实账号、密钥或私人内容，对应发现、策划、创作、发布与复盘五段工作流。

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>发现 · 工作台</strong><br>
      <sub>汇总候选选题、排期与今日待处理事项，结合账号画像筛选值得跟进的发现。</sub><br><br>
      <img src="assets/readme/screens/discover.png" width="100%" alt="FollvKit 工作台：发现与今日工作">
    </td>
    <td width="50%" valign="top">
      <strong>策划 · 选题库</strong><br>
      <sub>用灵感池、已定题、在做、已用和搁置五个状态管理选题，并关联栏目与排期。</sub><br><br>
      <img src="assets/readme/screens/plan.png" width="100%" alt="FollvKit 选题库看板">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>创作 · 内容</strong><br>
      <sub>按项目管理稿件与多平台版本，查看草稿、待发和已发布状态及素材。</sub><br><br>
      <img src="assets/readme/screens/create.png" width="100%" alt="FollvKit 内容列表">
    </td>
    <td width="50%" valign="top">
      <strong>发布 · 发布中心</strong><br>
      <sub>集中管理待发版本、排期与账号登录态，完成发布前检查和平台适配。</sub><br><br>
      <img src="assets/readme/screens/publish.png" width="100%" alt="FollvKit 发布中心">
    </td>
  </tr>
</table>

<p align="center">
  <strong>复盘 · 模型用量</strong><br>
  <sub>查看每次任务使用的模型、已确认的 token 用量和任务记录，作为复盘与成本核对的依据。</sub><br><br>
  <img src="assets/readme/screens/review.png" width="100%" alt="FollvKit 模型用量">
</p>

## 🚀 快速开始

**环境要求**：Linux、macOS 或 Windows 10/11；Python 3.10+（含 `venv` 模块）、Git。默认 OpenClaw 模式需要 Node.js 24.22.1+（24.x）、26.12.1+（26.x）或 27+（25.x 不兼容）；`--api` / `--skip-openclaw` 模式可放宽至 Node.js 20.19+、22.12+ 或 23+。FFmpeg 缺失时安装器会尝试自动安装，失败只降级提示（视频/音频类技能不可用）；Playwright/Chromium 下载失败也只降级提示（浏览器登录与发布不可用）。

> 仓库地址：`https://github.com/RayWu01/FollvKit`（建议使用 `git clone https://github.com/RayWu01/FollvKit FollvKit`）。注意：**项目还在优化中，不能直接使用**，安装步骤仅供提前了解与参与测试。

```bash
git clone https://github.com/RayWu01/FollvKit FollvKit
cd FollvKit
bash setup.sh
source .venv/bin/activate    # 激活后 follvkit 命令才可用（Windows：.venv\Scripts\activate）
follvkit doctor              # 检查运行环境
follvkit ping                # 测试 gateway 与 Agent 连通性
follvkit web                 # 启动 Web 工作台，访问 http://localhost:7860
```

Windows 原生安装请在 PowerShell 中执行（不需要 WSL）：

```powershell
git clone https://github.com/RayWu01/FollvKit FollvKit
cd FollvKit
Set-ExecutionPolicy -Scope Process Bypass
.\setup.ps1
.\.venv\Scripts\follvkit.exe doctor
.\.venv\Scripts\follvkit.exe web
```

Windows 安装器会优先通过 `winget` 自动安装缺失的 Python 3.10+、Node.js（24.22.1+ / 26.12.1+ / 27+，25.x 不兼容）、Git 和 FFmpeg；如果系统没有 `winget`，请先用官方安装器安装上述工具并加入 PATH，再重新运行 `.\setup.ps1`。安装器支持 PowerShell 5.1，会创建项目内 `.venv`，安装 Python 与前端依赖、构建 Web 生产包并安装 Playwright Chromium，使用独立的 `follvkit` OpenClaw profile。也可使用 `.\setup.ps1 -OpenClaw`、`.\setup.ps1 -SkipOpenClaw`、`.\setup.ps1 -NonInteractive` 控制安装模式。原生安装与 Web/CLI 入口已经提供，各技能及浏览器发布的 Windows 全链路兼容仍在持续完善。

`bash setup.sh` 是可重复运行的引导式安装器，支持以下参数（不要在一条命令里同时指定多个执行引擎选项）：

| 参数 | 行为 |
|---|---|
| `bash setup.sh` | 默认安装或复用 OpenClaw，并使用独立的 `follvkit` profile |
| `bash setup.sh --openclaw` | 显式选择 OpenClaw 模式（默认） |
| `bash setup.sh --api` | 仅聊天（API 直连）模式：跳过 OpenClaw 安装、profile 初始化、技能同步与 gateway 启动 |
| `bash setup.sh --skip-openclaw` | 跳过 OpenClaw，只安装 FollvKit 与 Web 依赖；进入 Web 后再选择已有 Agent 底座 |
| `bash setup.sh --strict` | 将降级警告视为安装失败（等价于 `FOLLVKIT_SETUP_STRICT=1`） |

交互终端下，`bash setup.sh` 会先询问是否安装或复用 OpenClaw，再询问是否创建或复用项目虚拟环境 `.venv/`（默认选择 `Y`）；使用上面的命令行参数或非交互环境时按所选模式与默认值继续。安装过程中会：

1. 检查 Python、Python `venv`、Node.js、Git 和 FFmpeg；缺少 Node.js 时按系统给出安装引导，FFmpeg 缺失时会尝试通过系统包管理器安装，装不上只降级提示。
2. 使用或创建项目虚拟环境 `.venv/`；如果系统缺少 `venv`，会提示安装对应系统包（例如 Debian/Ubuntu 的 `python3-venv`）。
3. 检查或安装 OpenClaw，并创建独立的 `follvkit` profile（`~/.openclaw-follvkit/`），不覆盖用户已有的 `~/.openclaw/`。
4. 安装 Python、Web、媒体和浏览器发布依赖，构建 React Web 工作台并安装 Chromium。Python 依赖与前端构建失败会停止；Chromium 下载失败只降级提示。
5. 同步 skills、校验 OpenClaw 配置并启动 gateway。

**模型 API Key 在浏览器里配，安装器不再在终端询问。** 装完运行 `follvkit web`，首次打开会直接停在「设置 → 模型配置」，填入 Key 保存即可 —— FollvKit 会自动写好 OpenClaw 配置并重启 gateway，不需要再跑一遍 `setup.sh`。这里还能拉取可用模型列表、做连通性自测。也可以复制 `.env.example` 为 `.env` 填好 Key，再运行 `follvkit doctor` 复检。

非致命问题（FFmpeg、Chromium、gateway 启动、模型未配置等）会收集起来在结尾汇总，并写入 `outputs/_install/last-install.json` 供 `follvkit doctor` 复述，安装本身仍以 0 退出。若希望这些问题直接让安装失败，可使用 `bash setup.sh --strict` 或设 `FOLLVKIT_SETUP_STRICT=1`。

安装完成后，`follvkit` 命令安装在项目的 `.venv` 中。先激活虚拟环境再运行（每次新开终端都要先激活）：

```bash
source .venv/bin/activate    # 激活后 follvkit 命令才可用（Windows：.venv\Scripts\activate）
follvkit doctor                 # 检查运行环境
follvkit ping                   # 实际测试 gateway 和 Agent
follvkit web                    # 启动 Web 工作台
# 或：follvkit chat              # 启动终端对话
```

> 如果提示 `follvkit: command not found`，就是虚拟环境没激活。也可以不激活、直接用完整路径运行，例如 `.venv/bin/follvkit doctor`（Windows：`.venv\Scripts\follvkit.exe doctor`）。

启动 Web 工作台后访问 `http://localhost:7860`。安装完成后可以运行 `follvkit doctor` 检查环境，运行 `follvkit ping` 检查 gateway 和 Agent 连通性。

如果 FollvKit 运行在 VSCode Remote SSH 连接的服务器上，需要在 VSCode 的“端口”面板转发服务器端口 `7860`，再打开面板显示的本地转发地址（本地端口可能不同）。服务器的 `localhost` 不是你电脑的 `localhost`；不要为了访问而把无认证的工作台暴露到公网。

安装器会统一安装 Web、媒体处理和浏览器发布所需的 Python 依赖；手动安装时可参考：

```bash
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -e .
python3 -m playwright install chromium
# 手动安装时仍需提前安装 ffmpeg
```

## ⚙️ 配置说明

最小配置只需要在项目根目录 `.env` 中提供一个可用的 LLM：

```bash
ANTHROPIC_API_KEY=你的_API_Key
CLAUDE_MODEL=anthropic/claude-sonnet-4-6
```

也可以使用 OpenAI 或 OpenAI-compatible 服务：

```bash
OPENAI_API_KEY=你的_API_Key
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o
```

如果聊天 API 不提供向量模型，请单独配置 Embedding API；否则 OpenClaw 会默认请求 `text-embedding-3-small`，可能得到“模型不可用”。不配置独立向量 API 时，FollvKit 会显式使用关键词记忆检索，不会反复请求聊天端点的 embedding 模型：

```dotenv
FOLLVKIT_EMBEDDING_API_KEY=你的向量_API_Key
FOLLVKIT_EMBEDDING_BASE_URL=https://your-embedding-provider.example/v1
FOLLVKIT_EMBEDDING_MODEL=你的向量模型名
```

修改向量 provider 或模型后，使用对应 profile 重建一次索引：

```bash
openclaw --profile follvkit memory index --force
```

或者使用其他 Anthropic-compatible 服务：

```bash
FOLLVKIT_LLM_API_KEY=你的_API_Key
FOLLVKIT_LLM_BASE_URL=https://你的服务地址/v1
CLAUDE_MODEL=你的模型名
```

安装器会把这些标准配置同步到 OpenClaw。OpenClaw 支持但 FollvKit 没有预设环境变量映射的其他 provider，可以按 OpenClaw 自身的 provider/auth 配置方式配置；FollvKit 不会覆盖这些自定义配置。

在 Web 设置的聊天通道中，自定义供应商可勾选“该模型会思考”，保存后会写入模型的 `reasoning: true`。OpenAI 兼容协议还可选择思考格式（OpenAI、DeepSeek 等），需与上游接口实际支持的格式一致；原生 Anthropic 协议使用其自身的思考格式，无需另选。新增行默认关闭，避免对非推理模型发送不支持的参数；已有声明会回显。取消勾选会写入 `reasoning: false`，仅移除该模型的思考相关兼容项，不影响工具等其它能力声明。保存 API 不传 `thinking` 时保持原有声明；启用时保留已有努力档位映射，不推测上游支持的档位。思考格式会写入 OpenClaw 的 `compat.thinkingFormat`，实际发送哪些参数由其版本和模型适配器决定；这只是能力声明，不保证网关支持推理，亦不覆盖 `FOLLVKIT_THINKING_LEVEL=off`；API 直连模式不提供此 OpenClaw 专用开关。对显式声明 `reasoning: false` 的当前模型，Web 调用 OpenClaw CLI 时会使用 `--thinking off`，避免禁用后仍请求不支持的 `medium` 档位。

`.env.example` 还列出了视频、音乐、语音等可选模型配置。只需要配置实际使用的能力，也可以在 Web 工作台的“技能库”中填写；没有配置的媒体 Skill 不会影响聊天、策划和文本创作。常见可选项包括：

| 能力 | 配置入口 | 额外依赖 |
|---|---|---|
| AI 视频 | `VIDEO_PROVIDER` 及对应服务的 Key、URL、模型 | 相应视频生成服务 |
| AI 音乐 | `MUSIC_PROVIDER` 及对应服务配置 | 相应音乐生成服务 |
| 云端配音 | `VOICE_PROVIDER` 及对应服务配置 | 相应语音生成服务 |
| 图片与音视频处理 | 无额外模型时也可使用本地工具 | FFmpeg |
| 浏览器发布 | 在 Web“账号”页面登录目标平台 | Playwright Chromium、有效平台账号 |

## 🧩 使用 FollvKit

发布中心提供“自动发布 / 人工审核发布”两条可选路径，默认保留原有自动发布流程。人工路径采用“AI 排版 → 人工审核 → 复制/导出 → 官方发布页亲自提交”，修改稿件或素材后需重新审核，导出和排期不等于已发布；公众号支持富文本复制和 HTML 预览。页面切换不更改全局发布权限；如需在 Web 后端禁用自动提交，可配置 `FOLLVKIT_PUBLISH_MODE=manual`。配置边界、登录状态和导出说明见[人工发布工作流](docs/manual-publishing.md)。

常用入口：

| 命令 | 作用 |
|---|---|
| `follvkit web [--port 7860]` | 启动 Web 工作台 |
| `follvkit chat` | 在终端开启多轮对话并选择账号画像 |
| `follvkit skill <name> -i "..." [-p <画像>]` | 直接运行指定 Skill；输入也可以是文件路径 |
| `follvkit doctor` | 检查 Python、Node.js、OpenClaw 和关键配置 |
| `follvkit ping` | 检查 gateway 与 Agent 连通性 |
| `follvkit gateway start\|stop\|restart\|status\|logs` | 管理 OpenClaw gateway |

所有技能都通过 FollvKit 的 Agent 执行。Agent 会读取对应 `SKILL.md`，调用脚本和工具，并把产物保存到 `outputs/`。

```bash
follvkit skill quality-gate -i "帮我检查这条小红书文案"
follvkit skill social-content -i "写一条介绍空间智能的微博"
follvkit skill quality-gate -i "这是一段待发布文案" -p 科技数码达人
```

Web 工作台提供同样的能力，并额外管理会话、素材、账号、画像、内容库和发布状态。拖入对话框的素材会作为结构化附件传给 Agent，用户消息只显示实际输入的文字。

## 🧬 账号画像

一个画像对应 `profiles/<名字>/` 目录，包含六个维度：定位、风格、受众、平台、偏好与红线、长期记忆。

```bash
cp -r profiles/_template "profiles/我的账号"
```

在 Web 的“画像”页面可以直接创建和编辑；同一画像可以跨多个已登录平台使用。

## 🏗️ 项目结构

```text
FollvKit/
├── follvkit/                    Python CLI：chat / web / skill / doctor / ping
├── web/                      FastAPI 后端与 React 工作台
├── skills/builtin/           发现、策划、制作、发布、归因技能
├── skills/shared/            跨技能脚本与参考资料
├── assets/                   品牌、README 媒体与用户导入素材
├── profiles/                 账号画像（每个画像一个目录）
├── outputs/                  内容项目与最终产物
├── agents/                   共享 Agent 工作区、底座配置与同步脚本
└── docs/                     能力规范、能力地图与架构文档
```

FollvKit 使用独立的 `follvkit` OpenClaw profile，不会覆盖你已有的 OpenClaw 配置。Web 默认运行在 `7860`；gateway 端口由 OpenClaw 决定（非默认 profile 会分配哈希端口，如 `follvkit` → `44944`，不是 `18789`），FollvKit 会自动解析，无需手配。

也可在「设置 → Agent 底座」选择 Hermes Agent。手动安装 Hermes 并启用 ACP：`hermes pm install --extra acp`；先用 `hermes profile list` 检查 `follvkit` profile，若不存在再运行 `hermes profile create follvkit --no-skills`，随后用 `hermes --profile follvkit setup` 配置。已有同名 profile 时先确认用途和状态，不要覆盖或删除。FollvKit 通过 Hermes CLI 选择该 profile，模型凭证仍由 Hermes 管理，不会复制默认 profile 或 FollvKit `.env` 中的模型凭证。profile 隔离 Hermes 自身配置和会话，不是操作系统沙箱；工具仍以运行 FollvKit 的账户权限访问文件。运行 `python -m follvkit.commands.hermes_skills` 可将缺失的内置技能目录复制到该 profile；脚本会通过 Hermes CLI 解析准确路径，且已有同名技能会原样保留。详见[Agent 底座配置](docs/agent-harnesses.md)。

## 📑 文档

- [热点数据源接入：Python 脚本 / HTTP 服务 / RSS 订阅](docs/trend-collectors.md)
- [渠道平台接入指南](docs/channel-platforms.md)
- [Agent 底座接入（OpenClaw / Codex / OpenCode / DeepSeek Harness / Hermes / ACP）](docs/agent-harnesses.md)
- [能力地图](docs/skill-function-mapping.md)
- [SKILL 接口规范](docs/SKILL-SPEC.md)
- [提示词与架构分层](docs/prompt-stack.md)
- [上下文预算诊断](docs/context-budget-diagnostics.md)
- [人工发布工作流](docs/manual-publishing.md)
- [模型用量：口径、来源与限制](docs/model-usage.md)
- [测试与门禁](docs/testing.md)
- [安全与隐私说明](SECURITY.md)
- [已知问题](docs/known-issues.md)
- [完整致谢](docs/ACKNOWLEDGMENTS.md)
- [上游来源与许可声明](docs/UPSTREAM-NOTICES.md)
- [许可证（Apache-2.0）](LICENSE)

## 🗺️ 开发计划（Roadmap）

按优先级排列，欢迎在 Issue / PR 中认领或补充：

- [ ] **1. 适配 Windows 系统** —— 完善原生 Windows 下安装、路径与编码、浏览器发布等全链路兼容。
- [ ] **2. 安装简易化** —— 降低上手门槛，减少手动步骤，提供更顺滑的一键安装体验。
- [ ] **3. 优化页面 Agent 交互** —— 改进 Web 工作台的对话交互、加载逻辑与流式反馈等体验细节。
- [ ] **4. 适配更多 Agent Harness** —— 完善现有 Codex / OpenCode 接入，并适配 Claude Code、DeepSeek harness 等更多运行框架。已有引擎的切换方式见 [Agent 底座接入](docs/agent-harnesses.md)。

## 🩹 已知问题与当前限制

- **早期版本**：FollvKit 仍在持续完善中，功能、安装体验与兼容性会继续调整，请勿把它当作已经完全稳定或已在所有环境验证过的成品。
- **Windows 链路未完全验证**：Windows 原生安装器与 Web/CLI 入口已经提供，但各技能、浏览器登录与发布在 Windows 上的全链路兼容仍在完善中。
- **部分环境依赖与连通性受限**：未安装 OpenClaw 或未配置 gateway/模型的环境下，部分 gateway 命令与 `follvkit ping` 的端到端链路可能无法使用或尚未验证；`setup.sh --check` 等安装器检查逻辑也可能仍在修复中。
- **公开仓库**：仓库位于 `https://github.com/RayWu01/FollvKit`；**项目还在优化中，不能直接使用**，官网或下载站暂未提供，请以该仓库为准。
- **敏感信息**：不要提交 `.env`、Cookie 或平台登录态；真实发布可能受平台验证、权限、风控与页面改版影响，建议首次使用预览与发布前检查。更多问题与规避方式见[已知问题](docs/known-issues.md)。

## 🙏 致谢

FollvKit 的技能体系和工作流受益于许多优秀的开源项目、工具与内容方法论。感谢所有原作者和社区贡献者；具体项目、用途和许可信息请查看[完整致谢](docs/ACKNOWLEDGMENTS.md)。

欢迎参与贡献与讨论。有想法、问题或改进建议，欢迎通过仓库 Issue 或 PR 联系维护者。

### 🤝 Contributors

<table>
  <tr>
    <td align="center" width="84"><a href="https://github.com/lidingm"><img src="https://github.com/lidingm.png?size=96" width="72" height="72" alt="lidingm"><br><strong>lidingm</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/qywMichelle"><img src="https://github.com/qywMichelle.png?size=96" width="72" height="72" alt="qywMichelle"><br><strong>qywMichelle</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/wulinjuan"><img src="https://github.com/wulinjuan.png?size=96" width="72" height="72" alt="wulinjuan"><br><strong>wulinjuan</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/arctanxarc"><img src="https://github.com/arctanxarc.png?size=96" width="72" height="72" alt="arctanxarc"><br><strong>arctanxarc</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/hongxingli319"><img src="https://github.com/hongxingli319.png?size=96" width="72" height="72" alt="hongxingli319"><br><strong>hongxingli319</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/mengyuyuan"><img src="https://github.com/mengyuyuan.png?size=96" width="72" height="72" alt="mengyuyuan"><br><strong>mengyuyuan</strong></a></td>
    <td align="center" width="84"><a href="https://github.com/Dear47"><img src="https://github.com/Dear47.png?size=96" width="72" height="72" alt="Dear47"><br><strong>Dear47</strong></a></td>
  </tr>
</table>

## ⚖️ 来源与许可

FollvKit 基于 [ZJU-REAL/Easel](https://github.com/ZJU-REAL/Easel)（Apache-2.0）二次开发，由社区独立维护，与上游团队不存在隶属关系，也不代表上游团队的官方背书。原始版权、上游来源与第三方组件署名保留在 [LICENSE](LICENSE)、[docs/UPSTREAM-NOTICES.md](docs/UPSTREAM-NOTICES.md) 与 [docs/ACKNOWLEDGMENTS.md](docs/ACKNOWLEDGMENTS.md) 中；使用、修改与分发请遵循 Apache-2.0 及其中列明的第三方许可。

当前尚未正式公开独立仓库、官网或下载站，仓库地址与发布渠道以发布方后续公布为准。
