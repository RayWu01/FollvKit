# RI-009 陌生人安装路径实测与阻断修复（2026-12-25）

## 摘要

本次在隔离临时目录、临时 `HOME` 与临时 `PATH` 下，复现并修复了陌生人从零安装 FollvKit 时确认的两个阻断项，并顺带修复了 `--check` 模式下其它会误改状态的分支。

实测结果：

- 修正后，无 `openclaw` 的干净机器执行 `bash setup.sh --check` 可完整走完并以退出码 `0` 结束。
- Node.js 版本不足时，`--check` 只记录安装动作、不调用 Homebrew；真实安装遇到 Homebrew 不可写等情况会输出清晰中文指引并以非零退出。
- 隔离副本下启动 `follvkit web`，`GET /` 与 `GET /api/status` 均返回 `200`。
- 完整依赖安装（`--skip-openclaw` 的 pip / npm / Chromium 全链路）因体积与时间原因未在本轮跑完，详见“未验证点”。

## 环境

- 日期：2026-12-25
- 仓库基线：`main` 分支，`16ebb48`；实测使用未提交工作树的临时副本（已排除 `.git`、`.venv`、`node_modules`、`outputs`、`output`、`输出`、`.env`、`profiles`、`config/trend-*` 等）。
- 系统：macOS（arm64），Bash 3.2.57（macOS 自带），Read-only 只读使用隔离临时副本。
- Node.js：
  - 干净机器实测使用单独下载的 Node.js `v24.22.1`；
  - 旧版本复现实测使用本机已有的 Node.js `v22.23.1`；
  - 模拟 Node.js 25.x 兼容提示由脚本文案与回归测试覆盖（`25.x` 不兼容）。
- Python：隔离实测通过临时 `PATH` 中的 Python `3.12.15` 执行（只读复用现有项目环境解释器，临时副本内不创建真实 `.venv`）；注意 macOS 自带 `/usr/bin/python3` 实测为 `3.9.6`，低于脚本要求的 Python 3.10+。
- 隔离目录约定：`/tmp/follvkit-ri009-v2-*`，其中包含临时 `repo/`、`home/`、`logs/`、`tmp/`；真实 home、真实仓库数据与真实凭据均未参与。

## 已确认阻断项与修复

### 1. `setup.sh --check` 在无 openclaw 的干净机器上退出 1

**复现**：临时副本 + Node.js 24.22.1 + 无 `openclaw`，运行 `bash setup.sh --check`。修正前在 `[3/8]` 记录 `openclaw 全局安装` 后，仍按真实安装路径校验 PATH，报“OpenClaw 安装后仍未在 PATH 中找到”并退出 `1`。

**修复**（`setup.sh`）：

- check 模式只通过 `emit_action`/`run_step` 记录 `openclaw 全局安装` 动作，不执行 npm 安装，也不把尚未安装的 `openclaw` 当作失败。
- 后续 profile 初始化在 check 模式下记录 `openclaw onboard` 动作；`oc_supports` 与 `config validate` 在无 openclaw 时跳过真实探测，只记录动作。
- 保留真实 run 模式的安装校验：npm 安装后仍找不到 `openclaw` 时，先正确取得空值并打印原有错误信息，再以非零退出（顺带修复了 Bash `set -e` 下 `OPENCLAW_BIN="$(command -v openclaw)"` 静默退出的问题）。
- 新增/更新回归用例：
  - `tests/test_setup_check_mode.py::test_check_mode_succeeds_without_openclaw`
  - `tests/test_setup_check_mode.py::test_run_mode_still_requires_openclaw_after_npm_install`

### 2. Node 版本不足 / macOS Homebrew 不可写时的提示

**复现**：Node.js 22.23.1 环境下运行 `bash setup.sh --check` 会进入 Node 24 安装分支。修正前 `--check` 也会直接调用 `brew install node@24`；真实 run 模式在 Homebrew 不可写时把原始 brew/Ruby 报错直接中断，缺少面向陌生人的说明。

**修复**（`setup.sh`）：

- check 模式下 Node 版本不足时，只记录 `Node.js 安装` 动作，不调用 Homebrew，不因 Homebrew 报错中止；同时输出安装指引。
- 真实 run 模式下，Homebrew 安装失败、`brew --prefix` 异常、无 Homebrew、Linux nvm 安装/切换失败、下载失败、解压失败、无 sudo 或复制 `/usr/local` 失败，均捕获失败并输出中文指引，然后以非零退出：
  - 推荐安装 Node.js `24.22.1+`（或 `26.12.1+` / `27+`）；
  - 说明 `nvm install 24.22.1`、`brew install node@24`、nodejs.org 官网方式；
  - 明确 Node.js `25.x` 不兼容；
  - 说明可配置 `FOLLVKIT_NODE_MIRROR`，且脚本不修改系统权限。
- 回归用例：
  - `tests/test_setup_check_mode.py::test_check_mode_with_old_node_records_install_without_calling_brew`
  - `tests/test_setup_node_floor.py::test_failed_homebrew_node_install_prints_actionable_chinese_guidance`

### 3. check 模式其它误改状态分支（隔离实测中发现并最小修复）

在无 `.env`、无 `.venv`、无 `openclaw` 的干净副本上运行 `--check` 时，又暴露了以下问题，均只影响 `--check` 状态隔离，已最小修复：

- 缺少 FFmpeg 时 `--check` 会真实调用 Homebrew/包管理器：改为只记录 `FFmpeg 安装` 动作并给出低级别提示。
- 缺少 `.env` 时 `--check` 会复制 `.env.example`：改为只记录 `准备 .env` 动作；同时修复 macOS Bash 3.2 在 `set -e` 下 `source` 不存在的 `.env` 即使带 `|| true` 也会直接退出（`rc=1`）的问题。
- 交互式 `--check` 可能创建 `.venv`：改为只记录动作或复用已有 `.venv`，不创建。

## 隔离实测记录

### 步骤 A：无 openclaw 干净副本 + Node.js 24.22.1

命令片段（隔离环境，临时 HOME / TEMP）：

```bash
cd /tmp/follvkit-ri009-v2-*/repo
env -i HOME=/tmp/follvkit-ri009-v2-*/home \
  TMPDIR=/tmp/follvkit-ri009-v2-*/tmp \
  TERM=dumb \
  PATH="/tmp/follvkit-ri009-v2-*/tools/node24/bin:<python3.12路径>:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  bash setup.sh --check
```

结果：

- 退出码：`0`
- 耗时：约 2 秒
- 输出尾：完成 `8/8` 流程，输出 18 条 JSON 动作；包含 `openclaw 全局安装`、`openclaw onboard`、`openclaw config validate` 动作记录。
- 摘要提示：“FollvKit 安装完成（有 1 项降级）”，降级项为“模型配置：还没有可用的 API Key，对话功能尚不可用”，属预期。
- 状态检查：临时副本未生成 `.env`，临时 HOME 未生成 `.openclaw-follvkit/`。

### 步骤 B：Node.js 22.23.1 + 不可用 Homebrew 的 `--check`

为验证旧 Node 检查不会触发真实 brew，用真实 Node.js 22.23.1 配合 PATH 前部的 fake `brew`（被调用会写 marker 并退出 1）运行 `bash setup.sh --check`：

- 退出码：`0`
- 耗时：约 2 秒
- 输出包含 `{"action":"run_step","key":"Node.js 安装",...}`，并提示：
  - `Node.js 22.23.1 不满足当前依赖要求；check 模式仅记录安装动作，不实际安装、不调用 brew。`
  - `请安装 Node.js 24.22.1+ ...`、`nvm install 24.22.1`、`Node.js 25.x 与当前依赖不兼容`。
- marker 未生成：fake `brew` 未被调用。

### 步骤 C：隔离启动 `follvkit web`

在临时副本、临时 HOME、无真实 `.env`/真实 outputs/profiles 的前提下，用临时端口 `17861` 启动 Web：

```bash
env -i HOME=/tmp/follvkit-ri009-v2-*/home \
  TMPDIR=/tmp/follvkit-ri009-v2-*/tmp \
  PATH="<node24路径>:<python3.12路径>:/usr/bin:/bin:/usr/sbin:/sbin" \
  PYTHONPATH=/tmp/follvkit-ri009-v2-*/repo \
  <python3.12> -m follvkit web --port 17861
```

结果：

- `GET /` → `200`（3,120 bytes）
- `GET /api/status` → `200`（34,890 bytes）；返回 JSON 含 `gateway:false`、`transport:"api"`，未包含真实凭据。
- 停止服务后复查端口 `17861` 已释放；该环境需要同时结束 uvicorn 子进程，已清理，无残留监听。

### 未执行/未验证点

- 当时的隔离实测未运行完整 `bash setup.sh --skip-openclaw` / `--api --skip-openclaw` 依赖安装全链路（停止点在第 5 步 Python 依赖安装之前）；该补测已于同一日期完成，见下节「完整安装补测记录（2026-12-25）」。
- 未安装全局 OpenClaw，未调用付费模型，未真实发布。
- “配置真实模型 Key → 产出内容”仍未验证：按要求禁止读取真实凭据，且未调用付费模型；补测仅以合成占位配置通过 doctor 静态检查，并用纯本地 HTTP API 保存第一条合成内容（见下节）。
- 未在真实用户目录执行，未 sudo，未修改系统权限。

## 验证命令与结果

```text
.venv/bin/python -m pytest \
  tests/test_setup_check_mode.py \
  tests/test_setup_failsoft.py \
  tests/test_setup_node_floor.py \
  tests/test_setup_auth.py \
  tests/test_installation.py -q
```

结果：`108 passed`。

文档路径校验：

```text
.venv/bin/python scripts/validate_document_paths.py
```

结果见提交回报（本轮结束时执行）。

## 结论与后续

- 陌生人干净机器上执行 `bash setup.sh --check` 不再因缺少 `openclaw` 或旧 Node 触发 Homebrew 而失败，且 `--check` 不写入 `.env` 或 OpenClaw 配置目录。
- 真实安装遇到 Node 版本不足且自动安装失败时，用户会看到可执行的中文安装建议和非零退出码。
- 仍建议由 RI-011 在 README 快速开始中补充（本轮未改 README）：
  1. 明确 prerequisites：Node.js 24.22.1+（25.x 不兼容）、Python 3.10+、可选 FFmpeg；macOS 自带 Python 3.9 可能不满足要求。
  2. 说明“干净机器不确定环境时先跑 `bash setup.sh --check`”：无 openclaw 时只记录动作并退出 0，不实际安装。
  3. 说明 Node 自动安装失败时的手动指引：`nvm install 24.22.1 && nvm use 24.22.1` 或官网安装，以及 `FOLLVKIT_NODE_MIRROR` 镜像变量。
  4. 说明 `--skip-openclaw` / `--api` 不安装 OpenClaw 的路径与安装后进入 Web 配置模型的步骤。
- 后续可选：在 CI 或独立干净容器中重复 `--skip-openclaw` 全链路安装（本次已在临时干净副本完成，见下节）。

## 完整安装补测记录（2026-12-25）

### 环境与隔离

- 系统：macOS（arm64），Bash 3.2.57。
- 仓库基线：`main` 分支 `5da87c0`（含下方「非交互默认创建 .venv」修复）；临时干净副本由 `git clone --no-hardlinks <repo> repo` 得到，克隆后工作树干净。
- Node.js：本机 `v22.23.1`；`--skip-openclaw` 走脚本中的 Web/仅聊天门槛（20.19+ / 22.12+ / 23+），无需安装默认模式要求的 Node.js 24.22.1+。
- Python：`3.14.7`（`venv` 模块可用）；macOS 自带 `/usr/bin/python3` 为 `3.9.6`，低于 3.10+ 门槛，未用于本次安装。
- 本机无 `openclaw`；FFmpeg `9.1` 已存在；PyPI 与 npm registry 可连通。
- 临时根目录：`/tmp/follvkit-ri009-full-<ts>/`，内含 `repo/`、`home/`（临时 `HOME`）、`logs/`、`tmp/`（临时 `TMPDIR`）；真实 home、真实 `.env`、真实 `outputs/`、`profiles/`、`~/.follvkit*`、`~/.openclaw*` 均未参与。
- 环境变量补充：`SSL_CERT_FILE=/etc/ssl/cert.pem`（macOS Python.org 3.14 默认未装 CA 证书包，缺省会让脚本的 PyPI 探测失败并自动回落清华镜像；指定系统 CA 后直连 pypi.org 正常）。

### 发现的非交互安装问题与最小修复（commit `5da87c0`）

- **现象**：修复前在无 TTY 的干净副本上执行 `bash setup.sh --skip-openclaw`，脚本输出“当前为非交互模式且未找到 .venv，将使用系统 Python”，不会按 README 所述“非交互环境按默认值（创建/复用 `.venv`）继续”；本机该 Python 3.14 的 `site-packages` 不可写，继续执行会让依赖脱离项目 `.venv`（或安装失败），无法得到 `.venv/bin/follvkit`。
- **修复**：在 `setup.sh` 抽出 `ensure_project_venv`，交互默认 `Y` 与非交互缺 `.venv` 时都创建/复用项目 `.venv`；无法创建时给出明确中文提示而非静默回退。
- **测试**：新增 `tests/test_setup_optional_harness.py::test_noninteractive_install_creates_project_venv_by_default`。
- **README 一致性**：README 快速开始已写明非交互环境按所选模式与默认值继续，修复后与脚本行为一致，未改 README。

### 完整安装（干净副本 + 临时 HOME）

命令（在 `<tmp>/repo` 内，全流程隔离且非交互）：

```bash
env -i \
  HOME=/tmp/follvkit-ri009-full-<ts>/home \
  TMPDIR=/tmp/follvkit-ri009-full-<ts>/tmp \
  PATH="<node22路径>:<python3.14路径>:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  TERM=dumb LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 \
  SSL_CERT_FILE=/etc/ssl/cert.pem \
  bash setup.sh --skip-openclaw
```

结果：

- 退出码：`0`
- 耗时：`154s`（约 2 分 34 秒；UTC 02:28:32 → 02:31:06）
- 日志关键行：
  - `✓ Node.js 22.23.1`、`✓ Python 3.14.7`、`✓ FFmpeg 9.1`
  - `当前为非交互模式，按默认选择创建项目虚拟环境 .venv` → `✓ 已使用虚拟环境：<tmp>/repo/.venv`
  - `✓ npm registry: npmjs.org（连通性正常）`、`✓ PyPI: pypi.org（连通性正常）`
  - `[====] Python 依赖安装 完成` → `✓ [2/2] follvkit 命令可用`
  - `✓ 前端已构建 → web/frontend/dist/`
  - `✓ 已创建 .env；模型与执行引擎可以稍后在 Web 设置`
  - `✓ Playwright Chromium 已就绪`（Chromium/Headless Shell 与 FFmpeg 下载到临时 HOME 缓存）
  - `✓ FollvKit 安装完成`（无降级警告汇总）
- 说明：未输入任何模型 Key，未使用真实凭据；`.env` 由 `.env.example` 生成。

### 隔离 `doctor`

`.venv/bin/follvkit doctor`（沿用临时 `HOME`、`TMPDIR` 与隔离 `PATH`）：

- 未配置模型时返回 `1`，唯一失败项为 `API 配置 FAIL`（提示填写 `FOLLVKIT_DIRECT_API_BASE_URL`），其余环境项全部 `OK`。
- 为验证 `doctor` 退出码 0，在临时副本 `.env` 追加纯合成占位配置（未发起任何模型或网络请求）：
  - `FOLLVKIT_DIRECT_API_BASE_URL=http://127.0.0.1:9/v1`
  - `FOLLVKIT_DIRECT_API_MODEL=ri009-demo-model`
  - `FOLLVKIT_DIRECT_API_KEY=<合成占位 Key>`
- 复查退出码：`0`；全部条目 `OK`（Python >= 3.10、venv、FFmpeg、fastapi/uvicorn/sse_starlette/multipart、Web frontend build、Playwright Chromium、API 配置（占位地址）、agent CLI、`agents/openclaw.json5`、`skills/builtin/`、`scripts/gateway.sh`），结尾 `✓ 环境就绪`。
- `doctor` 的 API 配置项只做静态格式检查，不会连接占位地址。

### 隔离 Web 与保存第一条内容（未调用模型）

在临时副本、临时 `HOME` 下用临时端口 `17865` 启动：

```bash
env -i HOME=/tmp/follvkit-ri009-full-<ts>/home TMPDIR=/tmp/follvkit-ri009-full-<ts>/tmp \
  PATH="<node22路径>:<python3.14路径>:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  TERM=dumb LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 SSL_CERT_FILE=/etc/ssl/cert.pem \
  .venv/bin/follvkit web --port 17865
```

- `GET /` → `200`（3,120 bytes）
- `GET /api/status` → `200`（34,889 bytes）；`runtime: "api"`、`transport: "api"`、`gateway: true`；未包含真实凭据。
- 第一条内容通过本地 HTTP API 保存（合成演示文案，未调用任何模型、未发布）：
  1. `POST /api/contents` → `200`，生成草稿 id `content-3f23918ef138`，`revision: 0`。
  2. `PUT /api/contents/content-3f23918ef138`，提交合成标题「RI-009 合成演示：第一份本地草稿」、正文（73 字符）、标签与平台 `xiaohongshu`，`revision: 0` → `200`，返回 `revision: 1`、`status: "draft"`。
  3. `GET /api/contents/content-3f23918ef138` → `200`，可见同一标题/正文，平台稿 `["xiaohongshu/image"]`。
  4. `GET /api/contents` → `200`，列表含该条内容（`count: 1`）。
- 落盘文件：`<tmp>/repo/outputs/content-3f23918ef138/` 下生成 `.follvkit-content.json`、`.follvkit.json`、`note.md`、`variants/`。
- 停止临时 Web（同时结束后台 uvicorn 子进程）后复查 `17865` 端口已释放；临时根目录与合成数据已删除，仅保留本记录中的路径占位。

### 本次补测未验证点与风险

- 未配置真实模型 API Key，未调用付费/真实模型，未验证真实对话生成。
- 未真实发布、未登录真实平台账号、未验证发布/浏览器登录全链路。
- 未安装全局 OpenClaw，未验证默认 `bash setup.sh`（OpenClaw 模式）与 Node.js 24+ 路径的全链路安装；`doctor` 的占位 API 配置仅证明静态校验通过。
- 未覆盖 Linux、Windows、macOS Intel 或其他 Python 3.10–3.13 组合。
