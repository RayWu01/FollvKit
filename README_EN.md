<p align="center">
  ⚠️ <strong>This project is still under optimization and is not ready for direct use.</strong>
</p>

<p align="center">
  <img src="assets/readme/brand.png#gh-light-mode-only" width="640" alt="FollvKit">
  <img src="assets/readme/brand-dark.png#gh-dark-mode-only" width="640" alt="FollvKit">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="README_JA.md">日本語</a>
</p>

<p align="center">
  Your local AI content workspace for individual social media creators.<br>
  Start with an idea, then discover, plan, create, publish, and learn.
</p>

<p align="center">
  Derived from <a href="https://github.com/ZJU-REAL/Easel">ZJU-REAL/Easel</a> (Apache-2.0) with no affiliation to the upstream team<br>
  Upstream source and copyright: <a href="docs/UPSTREAM-NOTICES.md">docs/UPSTREAM-NOTICES.md</a> · See Quick Start below for cloning and installation
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Agent-OpenClaw%20%7C%20Codex%20%7C%20OpenCode-111827?style=flat-square" alt="Agent runtimes: OpenClaw, Codex, OpenCode">
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.10+">
  <a href="docs/skill-function-mapping.md"><img src="https://img.shields.io/badge/Skills-100%2B-0F9D8A?style=flat-square" alt="100+ Skills"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2EA44F?style=flat-square" alt="License: Apache 2.0"></a>
</p>


## 🎨 What Is FollvKit?

FollvKit is a local AI content workspace for individual social media creators and solo teams. It connects Agent runtimes such as OpenClaw with account profiles, content Skills, and real media tools across five connected workflows — **Discover, Plan, Create, Publish, and Review (Attribution)** — with multi-platform publishing. You do not need to learn prompt engineering: give the Agent an idea and a goal, and it calls Skills and tools to actually produce the content and archive it by project.

Think of FollvKit as a content partner that remembers your positioning, audience, voice, platform constraints, preferences, and past performance. It stays with you from trend discovery through publishing, then carries what it learns into the next creation cycle. FollvKit supports Agent runtimes including OpenClaw, Codex, OpenCode, DeepSeek Harness, Hermes, and generic ACP. Its built-in and shared Skill library provides **100+ Skills** (**62 enabled by default**), and publishing covers ten platforms: Xiaohongshu, Douyin, Kuaishou, Zhihu, Bilibili, WeChat Channels, WeChat Official Accounts, X (Twitter), Juejin, and Toutiao.

**Who it is for**: individual creators and solo teams who want topic selection, production, publishing, and review in one workflow instead of spending time stitching tools together and learning prompts.

**Local-first**: content projects, assets, and account profiles stay in local project folders (`outputs/`, `profiles/`), and model API keys are stored locally in `.env` or Web settings rather than being committed to a public repository.

> The interface previews below come from the running FollvKit workspace, generated from an isolated copy with synthetic demo data — no real accounts, credentials, or private content.

FollvKit follows five connected workflows: **Discover** relevant trends and opportunities, **Plan** topics, hooks, scripts, and schedules, **Create** text, audio, and video, **Publish** checked and platform-ready content to the appropriate platforms, and **Review** performance insights back into the account profile.

### Local OpenAI-Compatible Gateways

Configure an independent gateway in `.env`:

```dotenv
FOLLVKIT_DIRECT_API_BASE_URL=http://localhost:50288/v1
FOLLVKIT_DIRECT_API_MODEL=your-model-id
FOLLVKIT_DIRECT_API_KEY=your-real-gateway-key
```

Use a base URL including `/v1`, not the full `/chat/completions` URL. Leave the key empty for gateways without authentication.

- `bash setup.sh` uses OpenClaw by default. A complete independent configuration creates the `local-api` provider with OpenClaw's tool runtime and permits requests to the configured private gateway. The model must support tool calling. Configure `.env` before installation; there is no terminal model-selection wizard.
- `bash setup.sh --api` skips OpenClaw installation, profile initialization, skills synchronization, and Gateway startup, and enables chat-only API direct mode. Alternatively, select **API direct** in the Web model settings, or set `FOLLVKIT_CHAT_TRANSPORT=api` manually.
- Direct mode supports streaming chat, separate multi-turn history, profiles, text/image attachments, stop, and reconnection. It cannot execute local tools, skills, or publishing. Start a new conversation after changing modes.
- Direct configuration only reads `FOLLVKIT_DIRECT_API_*`; it never falls back to `OPENAI_*`. CLI `chat`, `ping`, and `doctor` recognize direct mode. `ping` verifies actual connectivity; a configured badge alone does not.

These installer options apply to Linux/macOS `setup.sh`. Windows users can configure direct mode in `.env` or Web settings.

#### 📌 Usage Notes and Research Vision

> - **Use the Web workspace for the complete experience:** it includes conversations, assets, accounts, profiles, a content library, and publishing management beyond the CLI entry points, and it is our recommended way to use FollvKit; for terminal-only display quirks, see [Known Issues](docs/known-issues_EN.md).
> - **Be cautious with automated Xiaohongshu publishing:** automation may trigger verification, reach restrictions, or account risk. Use preview and preflight checks, and prefer human-confirmed publishing.
> - **Research applied to real life:** FollvKit brings research into real social media workflows. We will continue exploring social intelligence for AI in social media, including a deeper understanding of creators, audiences, and authentic interaction.

## ✨ Why FollvKit?

- **One Agent across the entire workflow:** discover trends, evaluate topics, plan calendars, generate copy and visuals, produce video, publish, and analyze results in one continuous flow.
- **Profile-driven creation:** each account has its own positioning, style, audience, platforms, preferences, boundaries, and long-term memory.
- **Executable Skills:** enabled image, card, voice-over, subtitle, editing, and publishing Skills include runnable tools and save deliverables to `outputs/`.
- **One source, many platforms:** adapt a single idea into Xiaohongshu cards, short video, a Zhihu article, or a short post while respecting platform conventions.
- **Project-based outputs:** source material, intermediate files, metadata, and final deliverables stay together for revision, retrying, and publishing.
- **A publishing and learning loop:** FollvKit supports login, adaptation, and publishing workflows for ten platforms — Xiaohongshu, Douyin, Kuaishou, Zhihu, Bilibili, WeChat Channels, WeChat Official Accounts, X (Twitter), Juejin, and Toutiao — with performance data feeding back into account profiles.

## 🧭 Five-Layer Content Workflow

1. **Discover:** aggregate trending topics, industry news, competitors, and user conversations to identify relevant opportunities.
2. **Plan:** turn opportunities into topics, titles, scripts, content series, and calendar entries.
3. **Create:** create copy, cards, posters, infographics, audio, and video deliverables.
4. **Publish:** adapt titles, copy, aspect ratios, and media for each platform, run preflight checks, and publish through logged-in accounts.
5. **Review (Attribution):** collect views, engagement, comments, and content performance, then preserve useful patterns in the account profile.

## 🧰 Implemented Capabilities

The trend radar accepts user-defined Python collectors, HTTP services, and RSS/Atom feeds through a versioned data contract. Its existing six platforms use the same pipeline; adding your own source does not require changing the frontend.

| Layer | Capabilities |
|---|---|
| **Discover** | Cross-platform trends and 30-day research, competitor account analysis, event calendars, account diagnosis and positioning analysis |
| **Plan** | Account onboarding, audience profiling, persona and voice, content strategy, topic matrices and scoring, trend adaptation, hooks, outlines, content calendars and monthly schedules, cross-platform repurposing |
| **Text & Visual** | Social copy, Xiaohongshu notes, video scripts, marketing copy, WeChat Official Account writing and layout, polishing and de-AI rewriting, quote cards, Xiaohongshu knowledge cards, posters, infographics, memes, AI images, image editing, background removal, asset management, and knowledge-base ingestion |
| **Audio & Video** | Text-to-speech voice-over, audio editing, automatic subtitles, video scripts, AI video, one-click short video, video editing, highlight clips, and video-to-article conversion |
| **Publish & Review** | Pre-publish compliance review, persona consistency checks, SEO optimization, multi-platform and cross-platform publishing (Xiaohongshu, Douyin, Kuaishou, Zhihu, Bilibili, WeChat Channels, WeChat Official Accounts, X, Juejin, Toutiao), comment interaction, publishing logs and content calendars, account analytics and trends, post scoring, content and monthly reviews, and profile memory |

> The `skills/` library currently ships 100+ built-in and shared Skills, 62 of which are enabled by default; disabled Skills remain available on demand. See [skills/CATALOG.md](skills/CATALOG.md) and the [capability map](docs/skill-function-mapping.md).

## 🖥️ Interface Preview

These screenshots are captured from the running FollvKit workspace using an isolated copy and synthetic demo data (no real accounts, credentials, or private content), covering the five workflows: Discover, Plan, Create, Publish, and Review.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Discover · Workbench</strong><br>
      <sub>Collect candidate topics, schedule, and today's tasks, and filter discoveries against the account profile.</sub><br><br>
      <img src="assets/readme/screens/discover.png" width="100%" alt="FollvKit workbench: discovery and today's work">
    </td>
    <td width="50%" valign="top">
      <strong>Plan · Ideas</strong><br>
      <sub>Manage ideas across five stages—inbox, shortlisted, in progress, used, and parked—and link them to series and schedules.</sub><br><br>
      <img src="assets/readme/screens/plan.png" width="100%" alt="FollvKit ideas board">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Create · Content</strong><br>
      <sub>Manage drafts, platform variants, statuses, and media by project.</sub><br><br>
      <img src="assets/readme/screens/create.png" width="100%" alt="FollvKit content library">
    </td>
    <td width="50%" valign="top">
      <strong>Publish · Publishing Center</strong><br>
      <sub>Review ready variants, schedules, and account login states before preflight checks and platform adaptation.</sub><br><br>
      <img src="assets/readme/screens/publish.png" width="100%" alt="FollvKit publishing center">
    </td>
  </tr>
</table>

<p align="center">
  <strong>Review · Model Usage</strong><br>
  <sub>Inspect the model used by each task, confirmed token usage, and task history for review and cost tracking.</sub><br><br>
  <img src="assets/readme/screens/review.png" width="100%" alt="FollvKit model usage">
</p>

## 🚀 Quick Start

**Requirements:** Linux, macOS, or Windows 10/11; Python 3.10+ (with the `venv` module) and Git. The default OpenClaw mode requires Node.js 24.22.1+ (24.x), 26.12.1+ (26.x), or 27+ (25.x is unsupported); `--api` / `--skip-openclaw` modes accept Node.js 20.19+, 22.12+, or 23+. When FFmpeg is missing, the installer tries to install it and only downgrades with a warning on failure (video/audio Skills become unavailable); a failed Playwright/Chromium download also only downgrades (browser login and publishing become unavailable).

> Repository: `https://github.com/RayWu01/FollvKit` (use `git clone https://github.com/RayWu01/FollvKit FollvKit`). Note: **this project is still under optimization and is not ready for direct use**; installation steps are for preview and testing only.

```bash
git clone https://github.com/RayWu01/FollvKit FollvKit
cd FollvKit
bash setup.sh
source .venv/bin/activate    # follvkit is installed in .venv; activate it first (Windows: .venv\Scripts\activate)
follvkit doctor              # check the environment
follvkit ping                # verify gateway and Agent connectivity
follvkit web                 # start the Web workspace, then open http://localhost:7860
```

For native Windows 10/11, run the following in PowerShell; WSL and Bash are not required:

```powershell
git clone https://github.com/RayWu01/FollvKit FollvKit
cd FollvKit
Set-ExecutionPolicy -Scope Process Bypass
.\setup.ps1
.\.venv\Scripts\follvkit.exe doctor
.\.venv\Scripts\follvkit.exe web
```

The Windows installer uses `winget` to install missing Python 3.10+, Node.js (24.22.1+ / 26.12.1+ / 27+, with 25.x unsupported), Git, and FFmpeg when available. If `winget` is unavailable, install those tools with their official installers, add them to PATH, and rerun `.\setup.ps1`. The installer supports Windows PowerShell 5.1, creates a project-local `.venv`, installs Python and frontend dependencies, builds the Web production bundle, installs Playwright Chromium, and uses an isolated `follvkit` OpenClaw profile. You can also pass `.\setup.ps1 -OpenClaw`, `.\setup.ps1 -SkipOpenClaw`, or `.\setup.ps1 -NonInteractive`. Native installation and the Web/CLI entry points are available; broader Windows compatibility across individual Skills and browser publishing is still being improved.

`bash setup.sh` is a rerunnable guided installer with these options (do not combine multiple execution-engine options):

| Option | Behavior |
|---|---|
| `bash setup.sh` | Install or reuse OpenClaw by default and use the isolated `follvkit` profile |
| `bash setup.sh --openclaw` | Explicitly select the default OpenClaw mode |
| `bash setup.sh --api` | Chat-only (API direct) mode: skip OpenClaw installation, profile initialization, Skills sync, and gateway startup |
| `bash setup.sh --skip-openclaw` | Skip OpenClaw and install only FollvKit and Web dependencies; choose an existing Agent runtime later in the Web workspace |
| `bash setup.sh --strict` | Treat downgrade warnings as installation failures (same as `FOLLVKIT_SETUP_STRICT=1`) |

In an interactive terminal, `bash setup.sh` first asks whether to install or reuse OpenClaw, then whether to create or reuse the project virtual environment `.venv/` (default `Y`). With the command-line options above or in a non-interactive environment, it proceeds with the selected mode and defaults. During installation it:

1. Checks Python, the Python `venv` module, Node.js, Git, and FFmpeg; when Node.js is missing it provides platform-specific guidance, and when FFmpeg is missing it tries the system package manager and downgrades with a warning on failure.
2. Uses or creates the project virtual environment `.venv/`; if the system lacks `venv`, it tells you which system package to install (for example `python3-venv` on Debian/Ubuntu).
3. Checks or installs OpenClaw and creates the isolated `follvkit` profile (`~/.openclaw-follvkit/`) without overwriting an existing `~/.openclaw/`.
4. Installs Python, Web, media, and browser-publishing dependencies, builds the React Web workspace, and installs Chromium. Python dependency or frontend build failures stop installation; Chromium download failures only downgrade.
5. Syncs Skills, validates the OpenClaw configuration, and starts the gateway.

**Configure your model API key in the browser — the installer no longer asks for it in the terminal.**
After installing, run `follvkit web`; on first open it takes you straight to *Settings → Model config*.
Enter your key and save, and FollvKit writes the OpenClaw configuration and restarts the gateway for you — no need to rerun `setup.sh`. The panel can also list a provider's available models and run a connectivity self-test. Alternatively, copy `.env.example` to `.env`, fill in a key, and run `follvkit doctor` to re-check.

Non-fatal problems — FFmpeg, Chromium, gateway startup, missing model config — are collected into a summary at the end and written to `outputs/_install/last-install.json` for `follvkit doctor` to repeat; the install itself still exits 0. To make those problems fail installation, use `bash setup.sh --strict` or set `FOLLVKIT_SETUP_STRICT=1`.

The `follvkit` command is installed in the project's `.venv`. Activate the environment first (in every new terminal):

```bash
source .venv/bin/activate    # follvkit is installed in .venv; activate it first (Windows: .venv\Scripts\activate)
follvkit doctor                 # check the environment
follvkit ping                   # verify gateway and Agent connectivity
follvkit web                    # start the Web workspace
# Or: follvkit chat              # start a terminal conversation
```

> If you see `follvkit: command not found`, the virtual environment is not activated. You can also run it by full path without activating, e.g. `.venv/bin/follvkit doctor` (Windows: `.venv\Scripts\follvkit.exe doctor`).

Open `http://localhost:7860` for the Web workspace. Run `follvkit doctor` to check the environment and `follvkit ping` to verify the gateway and Agent connection.

When FollvKit runs on a server accessed through VSCode Remote SSH, forward server port `7860`
in VSCode's Ports panel and open the displayed local forwarded address; the local port may differ.
The server's `localhost` is not your computer's. Do not expose an unauthenticated workspace publicly.

The installer prepares the Python dependencies required by the Web UI, media processing, and browser publishing; for manual setup:

```bash
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -e .
python3 -m playwright install chromium
# FFmpeg is also required on the system.
```

## ⚙️ Configuration

The minimum configuration is a usable LLM in the project-root `.env` file:

```bash
ANTHROPIC_API_KEY=your_api_key
CLAUDE_MODEL=anthropic/claude-sonnet-4-6
```

`.env.example` also documents optional video, music, voice, embedding, and Anthropic-compatible provider settings. Configure only the capabilities you use. Missing media-provider credentials do not prevent chat, planning, or text creation.

Custom chat providers in Web Settings expose a “该模型会思考” (reasoning-capable) checkbox.
Enabling it writes `reasoning: true`; OpenAI-compatible providers also offer a thinking format
(OpenAI, DeepSeek, etc.) that must match the upstream API. Native Anthropic uses its own format.
New rows default to off, while existing declarations are shown. Disabling reasoning writes
`reasoning: false` and removes only reasoning-related compatibility keys, preserving other
capabilities. Omitting `thinking` from the save API preserves existing declarations; enabling
it preserves existing effort mappings rather than guessing supported effort levels.
The format is stored as OpenClaw's `compat.thinkingFormat`; actual wire parameters depend
on its version and model adapter. This declares capability, not verified upstream support, and
does not override `FOLLVKIT_THINKING_LEVEL=off`. The switch is not available in direct API mode.
For a current model explicitly marked `reasoning: false`, Web uses `--thinking off`
when invoking the OpenClaw CLI rather than requesting an unsupported `medium` level.

| Capability | Configuration | Additional dependency |
|---|---|---|
| AI video | `VIDEO_PROVIDER` plus the provider key, URL, and model | A supported video service |
| AI music | `MUSIC_PROVIDER` plus provider settings | A supported music service |
| Cloud voice | `VOICE_PROVIDER` plus provider settings | A supported voice service |
| Local media processing | No model is required for supported local tools | FFmpeg |
| Browser publishing | Log in from the Web workspace's Accounts page | Playwright Chromium and valid platform accounts |

Never commit `.env`, cookies, or platform login state. Real publishing can be affected by verification, permissions, platform risk controls, and UI changes; use previews and checks for the first attempt.

The Publishing Center offers **Automatic publishing / Human-reviewed publishing**, retaining the existing automatic workflow by default. The manual path uses AI formatting, human review, copy/export, and personal submission on the official platform page. Editing the copy, tags, or media invalidates the previous review; copying, exporting, and scheduling never mark a post as published. WeChat Official Accounts support rich-text copy and an HTML preview. Switching paths does not change global publishing permissions; set `FOLLVKIT_PUBLISH_MODE=manual` to disable automatic Web submissions on the backend. See [the manual publishing guide](docs/manual-publishing.md) for configuration, browser login boundaries, and exports.

## 🧩 Using FollvKit

| Command | Purpose |
|---|---|
| `follvkit web [--port 7860]` | Start the Web workspace |
| `follvkit chat` | Start a multi-turn terminal conversation and select an account profile |
| `follvkit skill <name> -i "..." [-p <profile>]` | Run a Skill directly; input may also be a file path |
| `follvkit doctor` | Check Python, Node.js, OpenClaw, and essential configuration |
| `follvkit ping` | Check the gateway and Agent connection |
| `follvkit gateway start\|stop\|restart\|status\|logs` | Manage the OpenClaw gateway |

```bash
follvkit skill quality-gate -i "Review this social media post"
follvkit skill social-content -i "Write a post introducing spatial intelligence"
follvkit skill quality-gate -i "Review this draft" -p MyCreatorProfile
```

## 🧬 Account Profiles

Each profile is stored under `profiles/<name>/` and contains six dimensions: identity, style, audience, platforms, preferences and boundaries, and long-term memory.

```bash
cp -r profiles/_template "profiles/MyCreatorProfile"
```

Profiles can also be created and edited from the Web workspace.

## 🏗️ Project Structure

```text
FollvKit/
├── follvkit/                    Python CLI
├── web/                      FastAPI backend and React workspace
├── skills/builtin/           Discover, plan, create, publish, and review Skills
├── skills/shared/            Shared scripts and references
├── assets/                   Brand, README media, and imported assets
├── profiles/                 Account profiles
├── outputs/                  Content projects and final deliverables
├── agents/                   Shared Agent workspace, harness configuration, and sync scripts
└── docs/                     Specifications, capability map, and architecture docs
```

FollvKit uses an isolated `follvkit` OpenClaw profile and does not overwrite an existing OpenClaw setup. The Web workspace defaults to port `7860`; the gateway port is chosen by OpenClaw (non-default profiles get a hashed port — `follvkit` → `44944`, not `18789`) and is resolved automatically by FollvKit.

Hermes Agent is also available in **Settings → Agent runtime**, through its native ACP server and a separate `follvkit` profile. Credentials stay in Hermes; the default OpenClaw setup remains available. See [the Harness guide](docs/agent-harnesses.md).

## 📑 Documentation

- [Trend collectors: Python scripts / HTTP services / RSS feeds (Chinese)](docs/trend-collectors.md)
- [Channel platform integration guide (Chinese)](docs/channel-platforms.md)
- [Agent harness integration: OpenClaw / Codex / OpenCode / DeepSeek Harness / Hermes / ACP (Chinese)](docs/agent-harnesses.md)
- [Capability map](docs/skill-function-mapping.md)
- [SKILL interface specification](docs/SKILL-SPEC.md)
- [Prompt and architecture layers](docs/prompt-stack.md)
- [Context budget diagnostics](docs/context-budget-diagnostics.md)
- [Human-reviewed publishing workflow (Chinese)](docs/manual-publishing.md)
- [Model usage: definitions, sources, and limits (Chinese)](docs/model-usage.md)
- [Testing and gates (Chinese)](docs/testing.md)
- [Security and privacy (Chinese)](SECURITY.md)
- [Known issues](docs/known-issues_EN.md)
- [Full acknowledgments](docs/ACKNOWLEDGMENTS.md)
- [Upstream notices and licenses](docs/UPSTREAM-NOTICES.md)
- [License (Apache-2.0)](LICENSE)

## 🗺️ Roadmap

Ordered by priority — contributions welcome; feel free to claim or add items via Issues/PRs:

- [ ] **1. Windows support** — Complete native Windows compatibility across installation, paths/encoding, and browser publishing.
- [ ] **2. Simpler installation** — Lower the barrier to entry with fewer manual steps and a smoother one-click setup.
- [ ] **3. Better in-app Agent UX** — Improve the Web workbench's chat interaction, loading logic, and streaming feedback.
- [ ] **4. More Agent harnesses** — Improve the existing Codex / OpenCode integrations and support additional runtimes such as Claude Code and DeepSeek harness. See [Agent harness integration](docs/agent-harnesses.md) for switching between existing engines.

## 🩹 Known Issues and Current Limitations

- **Early-stage software**: FollvKit is still under active development; features, installation experience, and compatibility will keep changing. Do not treat it as fully stable or as verified in every environment.
- **Windows coverage is incomplete**: Native Windows installation and Web/CLI entry points are available, but full end-to-end compatibility across individual Skills, browser login, and publishing is still being improved.
- **Some environments have limited connectivity**: Without OpenClaw or a configured gateway/model, some gateway commands and end-to-end `follvkit ping` checks may be unavailable or unverified; installer check paths such as `setup.sh --check` may also still be under repair.
- **Public repository**: The repository is at `https://github.com/RayWu01/FollvKit`; **the project is still under optimization and is not ready for direct use**. An official website or download site is not provided yet — please rely on this repository.
- **Sensitive data**: Never commit `.env`, cookies, or platform login state. Real publishing can be affected by platform verification, permissions, risk controls, and UI changes; start with previews and preflight checks. See [Known Issues](docs/known-issues_EN.md) for more problems and workarounds.

## 🙏 Acknowledgments

FollvKit's Skill system and workflows benefit from many excellent open-source projects, tools, and content methodologies. We thank their original authors and contributors. See the [full acknowledgments](docs/ACKNOWLEDGMENTS.md) for projects, usage, and license information.

Contributions and discussion are welcome. If you have ideas, questions, or improvements, please reach the maintainers through Issues or PRs.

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

## ⚖️ Source and License

FollvKit is based on [ZJU-REAL/Easel](https://github.com/ZJU-REAL/Easel) (Apache-2.0) and is independently maintained by the community. It has no affiliation with, and is not officially endorsed by, the upstream team. Original copyright, upstream attribution, and third-party notices are preserved in [LICENSE](LICENSE), [docs/UPSTREAM-NOTICES.md](docs/UPSTREAM-NOTICES.md), and [docs/ACKNOWLEDGMENTS.md](docs/ACKNOWLEDGMENTS.md); use, modification, and distribution are subject to Apache-2.0 and the third-party licenses listed there.

No standalone repository, website, or download site has been publicly launched yet; the repository address and release channels will be announced by the maintainers.
