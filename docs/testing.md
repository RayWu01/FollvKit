# 测试与门禁

本页记录 FollvKit 明确定义的「核心门禁」、干净 clone 下的可复现命令、预期输出，以及本机全量测试的已知环境限制。本文命令均在隔离临时目录、临时 `HOME` 下实测验证（2026-12-25）。

## 环境要求

- **Python**：3.10+（含 `venv` 模块）。本次实测使用 Python 3.14.7；macOS 自带的 `/usr/bin/python3` 可能是 3.9，低于最低要求，请使用 3.10+ 的解释器。
- **Node.js / npm**：前端门禁与 CI 使用 Node.js 24（`.github/workflows/ci.yml`）。若走默认 OpenClaw 安装模式，`setup.sh` 要求 Node.js 24.22.1+（24.x）、26.12.1+（26.x）或 27+（25.x 不兼容）；`--api` / `--skip-openclaw` 模式以及仅跑前端门禁时可放宽至 Node.js 20.19+、22.12+ 或 23+。本次实测使用 Node.js v22.23.1、npm 10.9.8，前端门禁全部通过。
- **Git**；FFmpeg 与 Playwright Chromium 仅在媒体/浏览器相关功能需要，核心门禁不依赖它们。

## 安装测试依赖

`pyproject.toml` 目前没有 `[project.optional-dependencies]` 或 dev extras，测试依赖需要额外安装 `pytest`。在干净 clone 中验证可用的最小命令：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install --prefer-binary -e . pytest
```

- `--prefer-binary` 与 `setup.sh` 一致，优先使用预编译 wheel，避免为 `biliup` 等依赖现编 Rust 扩展。
- 实测（macOS arm64 / Python 3.14.7 / 干净 clone + 临时 `HOME`）耗时约 **124 秒**，会安装 Web、媒体与浏览器发布依赖（下载量较大，约 GB 级）。
- 不需要 `source .venv/bin/activate`，下文均用 `.venv/bin/python` 显式调用。
- 也可以用 `bash setup.sh`（Windows 为 `setup.ps1`）完成完整安装（包含 Python 依赖、前端依赖、构建与 Chromium）；但只跑核心门禁不需要安装 Chromium。

前端测试文件会从 `web/frontend/node_modules` 加载 `typescript`，因此干净 clone 必须先安装前端依赖：

```bash
cd web/frontend && npm ci
```

实测干净 clone 未先执行 `npm ci` 时，`node --test tests/frontend/*.test.mjs` 会因 `Cannot find module 'typescript'` 失败（48 个测试文件项失败）；`npm ci` 后全部通过。

## 核心门禁

### 1. Python 核心子集

全量 Python 套件在本机存在已知环境失败（见下文），不能作为干净 clone 的通过门禁。以下子集覆盖文档路径、技能库与同步、内容工作区、策划、数据迁移、安装/工作区解析、设置与代理、Web/画像安全、人工发布与输出路径等主要后端契约，在干净 clone + 临时 `HOME` 下稳定通过：

```bash
.venv/bin/python -m pytest -q \
  tests/test_document_paths.py \
  tests/test_skill_library.py \
  tests/test_content_workspace.py \
  tests/test_planning.py \
  tests/test_migrate_to_follvkit.py \
  tests/test_proxy_settings.py \
  tests/test_settings_stale_mirror.py \
  tests/test_doctor_config_path.py \
  tests/test_web_security.py \
  tests/test_persona_security.py \
  tests/test_manual_publishing.py \
  tests/test_output_paths.py \
  tests/test_core.py \
  tests/test_skills_sync.py \
  tests/test_workspace_resolution.py \
  tests/test_installation.py
```

预期结果：**489 passed, 3 skipped**（约 2 秒，实测 2.17 秒）。3 个 skipped 是 `tests/test_skills_sync.py` 中只在真实 Windows 上运行的 junction 用例（非 Windows 跳过属正常）。

> 注意：如果当前 shell 已导出 `FOLLVKIT_CHAT_TRANSPORT=api` 等 `FOLLVKIT_*` 环境变量，设置保存相关用例会按 API 直连模式分支运行并失败。复现请使用干净环境（例如新终端，或在隔离的 `env -i` 环境下运行），不要继承宿主 Agent/IDE 注入的 `FOLLVKIT_*` 变量。

技能导入与受管目录回归（RI-017 一期；全部使用 `tmp_path` 与环境变量覆盖，网络被 mock 禁用）：

```bash
.venv/bin/python -m pytest tests/test_skill_registry.py -q
```

### 2. 前端门禁

```bash
cd web/frontend && npm ci && npm run lint && npm run build
cd ../.. && node --test tests/frontend/*.test.mjs
```

预期结果（干净 clone + 临时 `HOME` + Node.js v22.23.1 实测）：

- `npm ci`：`added 32 packages`，约 3 秒；
- `npm run lint`：`Found 4 warnings and 0 errors.`（oxlint，121 个文件，退出码 0）；
- `npm run build`：`tsc -b && vite build` 成功，`dist/index.html` 与 `dist/assets/*` 生成（约 1 秒；仅有 chunk 大于 500 kB 的提示）；
- `node --test tests/frontend/*.test.mjs`：**486/486 通过**（`# pass 486`、`# fail 0`，约 2 秒）。

### 3. 校验脚本

```bash
.venv/bin/python scripts/validate_document_paths.py
.venv/bin/python scripts/validate_skills.py
.venv/bin/python scripts/validate_skill_commands.py
```

预期结果（全部退出码 0；计数会随文档与技能增减变化，以下为 2026-12-25 本次实测）：

- `OK: 1637 repository paths checked across 586 documentation and prompt files`
- `OK: 122 skills and publisher execution contracts conform`
- `OK: 618 documented Python commands match their argparse schemas`

## 干净 clone 复现记录（2026-12-25）

- 仓库：本地 `main`（实测时基线 `0fe39ee`），克隆到 `/tmp/follvkit-p1-gates-<ts>`；
- 隔离环境：临时 `HOME=/tmp/follvkit-p1-gates-<ts>-home`、临时 `TMPDIR=/tmp/follvkit-p1-gates-<ts>-tmp`，最小化环境变量（`env -i`，避免继承宿主注入的 `FOLLVKIT_*`）；
- 系统：macOS（arm64）；Python 3.14.7；Node.js v22.23.1；npm 10.9.8。

| 步骤 | 实测耗时 | 结果 |
|---|---|---|
| `git clone <本地仓库> /tmp/follvkit-p1-gates-<ts>` | < 1 秒 | 干净副本，`git status` 干净 |
| `python3 -m venv .venv` + `.venv/bin/python -m pip install --prefer-binary -e . pytest` | 124 秒 | 退出码 0 |
| Python 核心子集（16 个测试文件） | 2.17 秒 | 489 passed, 3 skipped |
| `cd web/frontend && npm ci` | 3 秒 | 退出码 0 |
| `npm run lint` | < 1 秒 | 4 warnings, 0 errors |
| `npm run build` | 约 1 秒 | `✓ built`，退出码 0 |
| `node --test tests/frontend/*.test.mjs`（在 `npm ci` 后） | 2 秒 | 486 passed, 0 failed |
| `validate_document_paths.py` / `validate_skills.py` / `validate_skill_commands.py` | 均 < 1 秒 | 3 个校验均输出 OK，退出码 0 |
| 全量 `pytest -q`（从仓库根运行，供对照） | 101 秒 | 39 failed, 2778 passed, 64 skipped（已知环境限制，见下） |

临时目录与临时 `HOME` 在复现完成后已清理。

## 已知环境限制与全量测试失败

**全量 Python 套件在本机有已知环境失败**：本机开发环境全量 `pytest tests/ -q` 约有 95 个既有失败（API 直连模式、沙箱与进程限制等）；在本次干净 clone + 临时 `HOME` + 最小化环境变量下，从根目录运行全量 `pytest -q`（会同时运行 `skills/` 自带用例）的实际结果为 **39 failed, 2778 passed, 64 skipped**。因此不要把「全量 pytest 全绿」写进门槛或文档。

本次复现中观察到的失败集中在以下环境相关类别（测试文件与用例数按本次运行统计）：

| 类别 | 本次失败数 | 涉及文件（示例） | 原因摘要 |
|---|---|---|---|
| 进程隔离/资源限制 | 25 | `tests/test_trend_collectors.py`（18）、`tests/test_trend_defense.py`（2）、`tests/test_trend_portability.py`（1）、`tests/test_trend_uploads.py`（4） | 趋势采集子进程的 `process_limits` 探测/隔离在当前宿主沙箱中失败（`CollectorError: isolation_failed`）、子进程回收/上传配置测试受宿主进程限制影响 |
| 安装器检查模式依赖 PATH 中的 Python 3.10+ | 10 | `tests/test_setup_check_mode.py`（10） | 测试子进程使用最小 `PATH`，命中了系统的 Python 3.9，`setup.sh --check` 按预期报「Python 版本过低」；在 PATH 前置 Python 3.10+ 的开发机可正常通过 |
| 终端/进程探测受限 | 3 | `tests/test_setup_optional_harness.py`（2）、`tests/test_setup_process_safety.py`（1） | 沙箱缺少可用 pty 设备（`OSError: out of pty devices`）、`ps` 被拒绝（`PermissionError: Operation not permitted`） |
| 可选 OCR/媒体环境 | 1 | `tests/test_breakdown_studio.py`（1） | 当前环境缺少对应 OCR 能力，返回 `partial` 而非 `available` |

说明：

- 以上失败均为环境/沙箱/可选工具差异，不是核心子集或校验脚本的问题；核心子集与三个校验脚本在干净 clone 下通过。
- 不同机器（是否安装 OpenClaw、是否有可用 pty/`ps`、Python 3.10+ 是否在 PATH 前部、是否配置 OCR/FFmpeg 等）的全量失败数和失败清单会不同；请以你本机实际输出为准，不要照抄本表当作唯一清单。
- 如果某个全量失败不在上述类别中，请附上脱敏后的失败输出按 Issue 模板反馈。
