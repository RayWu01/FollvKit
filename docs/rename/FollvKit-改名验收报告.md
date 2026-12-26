# FollvKit 改名验收报告

日期：2026-12-25（Asia/Shanghai）
执行者：DeepSeek Harness（dsh 执行 Worker）
依据：RI-008 全仓改名 FollvKit 执行任务书
历史记录：2026-12-09 的 `Rilooo-改名验收报告.md`、`Rilooo-项目改名执行指南.md`、`browser-acceptance-v2.json`、`remaining-references.json` 保留不改，作为上一轮迁移证据。

> 公开版说明：本文中的本机绝对路径已脱敏为占位符（`<原项目根>`、`<新项目根>`、`<仓外归档目录>`、`<用户主目录>`），历史事实与结论保持不变。

## 1. 结论摘要

**仓库内改名完成，主管收尾已完成。** 产品展示名统一为 `FollvKit`，技术标识统一为 `follvkit` / `FOLLVKIT_`。仓库目录已由主管从 `<原项目根>` 迁至 `<新项目根>`，本地提交 `97ee21b`（未 push）；仓库内所有当前身份、命令、路径、profile 与截图引用已指向新身份。

- 新根（已切换）：`<新项目根>`
- Web 地址保持：`http://localhost:7860`（端口与 origin 不变）
- 上游来源保留：`ZJU-REAL/Easel`、Apache-2.0、`docs/ACKNOWLEDGMENTS.md`、`LICENSE`、第三方 NOTICE/LICENSE、`docs/history/`
- Worker 阶段未 commit、未 push、未切换分支、未修改 remote 与历史；主管收尾已本地提交 `97ee21b`（未 push），并执行 `scripts/migrate_to_follvkit.py --apply`（23 项操作，manifest 与 `.env` 备份已移出仓库至 `<用户主目录>/.follvkit-migration-20261224/`）
- 未修改 `.env`、`outputs/`、`output/`、`输出/`、`profiles/`、`config/` 内受保护数据

验收四条结论：

1. **全仓扫描**：`git grep -I -i rilooo` 命中 10 个已跟踪文件、178 处，全部在 `docs/rename/remaining-references-follvkit.json` 登记（`history` / `migration-record` / `migration-tool` / `migration-test` / `migration-policy-doc` / `user-content` / `migration-tool-build`）；活跃代码/配置/活动文档命中为 0。
2. **doctor / web**：`.venv/bin/follvkit doctor` 全部 OK（退出 0）；`.venv/bin/follvkit web --port 17860` 启动后 `GET /` 与 `GET /api/status` 均 HTTP 200，随后停止进程，无残留监听。
3. **测试**：Python 全量 `31 failed / 2722 passed / 24 skipped`，31 个失败全部是基线既有环境失败（FFmpeg drawtext 字体、PTY 交互、趋势采集子进程/超时、进程组等，逐一为基线子集）；前端 `node --test` 486 passed，`npm run build` 成功，`npm run lint` 4 warnings / 0 errors；`scripts/validate_skills.py`、`validate_skill_commands.py`、`validate_document_paths.py` 全部通过。
4. **git 状态**：未 commit；`main`、HEAD `2df10a1`、remote 未变；工作区有 553 个已跟踪文件改动 + 4 个未跟踪新增文件（含本报告，见第 4.6 节）。

## 2. 身份映射落地

| 用途 | 旧值 | 当前值 |
|---|---|---|
| 产品展示名 | Rilooo | `FollvKit` |
| Python 分发包 / import 包 / CLI | `rilooo` | `follvkit` |
| Python 包目录 | `rilooo/` | `follvkit/` |
| CLI 入口 | `rilooo.cli:main` | `follvkit.cli:main` |
| 环境变量前缀 | `RILOOO_` | `FOLLVKIT_` |
| 前端包名 | `rilooo-frontend` | `follvkit-frontend` |
| OpenClaw / Hermes profile | `rilooo` | `follvkit` |
| OpenClaw 默认状态目录 | `~/.openclaw-rilooo` | `~/.openclaw-follvkit`（profile 哈希端口 `follvkit → 44944`，由解析器计算，不写死） |
| 浏览器用户目录 | `~/.rilooo-browser-profiles` | `~/.follvkit-browser-profiles` |
| 旧项目状态目录 | `~/.rilooo` | `~/.follvkit` |
| 预算插件 | `rilooo-tool-budget` / `@rilooo/tool-budget` | `follvkit-tool-budget` / `@follvkit/tool-budget` |
| 技能元数据 | `Rilooo-META.md`（102 个） | `FollvKit-META.md`（102 个） |
| 内容元数据 | `.rilooo.json` / `.rilooo-content.json` | `.follvkit.json` / `.follvkit-content.json` |
| 浏览器存储键 | `easel*` → `rilooo*` | `follvkit*`（标记 `follvkit_browser_migrated_v2`、报告 `follvkit_browser_migration_report`、事件 `follvkit-before-page-change`） |
| 本地唯一源码根 | `<原项目根>` | `<新项目根>` |
| Web 地址 | `http://localhost:7860` | 保持不变 |
| Python 版本 | 0.3.0 | 0.3.0（未改） |

## 3. 主要改动

### 3.1 重命名（`git mv`，27 个纯 R + 154 个 RM，合计 181 个重命名）

- `rilooo/` → `follvkit/`（76 个包文件）
- 102 个 `skills/**/Rilooo-META.md` → `FollvKit-META.md`
- `skills/builtin/real-lab-paper2video-v1/scripts/` 下旧名视频脚本 `rilooo_video.py` → `follvkit_video.py`
- `web/static/rilooo-icon.png`、`web/static/rilooo-icon-transparent.png` → `follvkit-icon*.png`（位图内容保留原图，见第 6 节）
- 历史文件不重命名：`docs/rename/Rilooo-改名验收报告.md`、`docs/rename/Rilooo-项目改名执行指南.md`、`scripts/migrate_to_rilooo.py` 原样保留

### 3.2 Python 包、CLI、环境变量与运行入口

- `pyproject.toml`：`name=follvkit`、description 更新为 FollvKit CLI、`[project.scripts] follvkit = "follvkit.cli:main"`、`include = ["follvkit*"]`
- 全仓 imports / 模块字符串 / monkeypatch 目标 / subprocess 参数 / logger 名 / `python -m follvkit` / 测试名同步改名；旧 `rilooo.egg-info` 已移除
- `.venv` 为离线 editable 重装（环境未联网、venv 未安装 `setuptools`，因此用等价手动方式重建 `follvkit` editable finder、dist-info、console script，并移除旧 `rilooo` 入口/元数据）；`pip show follvkit`、`import follvkit`、`.venv/bin/follvkit` 均正常
- 环境变量 `RILOOO_*` → `FOLLVKIT_*`（读写两端、白名单、`setup.sh`、`setup.ps1`、`agents/`、`.env.example`、文档与测试）；本地 `.env` 未读未改未打印
- `setup.sh`、`setup.ps1`、`agents/sync.sh`、`agents/openclaw.json5`、`.github/workflows/`、`PSScriptAnalyzerSettings.psd1`、`conftest.py`、`pytest.ini` 同步更新

### 3.3 技能与内容元数据

- 102 个技能元数据改名 `FollvKit-META.md`；`skill_library.py`、`scripts/audit_skill_security.py`、`validate_skills.py`、`scripts/validate_skills.py`、`skills/CATALOG.md`、测试与文档引用同步
- 各技能内作者、许可证、NOTICE、上游链接原样保留（未改写为 FollvKit）
- `scripts/migrate_outputs.py`、`skills/shared/scripts/manifest.py` 等读写改为 `.follvkit.json` / `.follvkit-content.json`
- 旧 `scripts/migrate_to_rilooo.py` 保留不删，仅作为 2026-12-09 历史迁移工具登记在白名单

### 3.4 新增一次性迁移工具 `scripts/migrate_to_follvkit.py`

- 默认 `--dry-run`、显式 `--apply`、支持 `--rollback <manifest>`、`--root`/`--home`/`--manifest-dir` 可指向临时样例
- 迁移 `.rilooo.json`→`.follvkit.json`、`.rilooo-content.json`→`.follvkit-content.json`、`.env` 中 `RILOOO_*`→`FOLLVKIT_*`、`~/.openclaw-rilooo`→`~/.openclaw-follvkit`、`~/.rilooo-browser-profiles`→`~/.follvkit-browser-profiles`、`~/.rilooo`→`~/.follvkit`、`.rilooo.lock`→`.follvkit.lock`
- 幂等、冲突不覆盖、日志不记录秘密值（只记键名）、`.env` 权限保持 600、manifest 可回滚
- 真实仓库 `--dry-run` 输出：计划 23 个操作（2 个 env-key、18 个 meta-rename、2 个 state-rename、1 个 lock-rename），退出 0；未执行 `--apply`
- 新增测试 `tests/test_migrate_to_follvkit.py`（8 个，全部在临时目录运行，覆盖 dry-run 无改动、apply、幂等、冲突不覆盖、重复元数据跳过、env 去重、回滚、秘密值不落日志）

### 3.5 前端与浏览器存储

- `web/frontend/package.json` 与 `package-lock.json` 根 name 改 `follvkit-frontend`（未升级依赖）
- 界面文案、标题、meta、aria/alt/title、错误、空状态、默认导出名、页面标题、API 文档标题、`web/app.py`、组件、`web/static/*.html`、`web/frontend/index.html` 展示名改为 FollvKit；静态图标引用改 `follvkit-icon-transparent.png` / `follvkit-icon.png`
- `web/frontend/src/lib/browserStorageMigration.ts` 改为一次性双旧前缀迁移：`rilooo` 优先、`easel` 次之，目标 `follvkit*`；目标键存在且值相同去重、值不同保留新值+旧键并报冲突、损坏 JSON 保留旧键报 `invalid`、截止 2027-06-30、标记/报告改为 `follvkit_browser_migrated_v2` / `follvkit_browser_migration_report`
- `web/frontend/index.html` 主题预加载兼容段先读 `follvkit_theme`，再依次兼容 `rilooo_theme`、`easel_theme`
- `scripts/browser_storage_migration.js` 同步为双旧前缀手动恢复工具；`docs/rename/browser-storage-recovery.md` 同步更新
- `tests/frontend/browserStorageMigration.test.mjs` 扩到 13 个用例，覆盖两代旧键、双旧前缀去重/冲突、损坏 JSON、过期 no-op、幂等、写入失败、标记与报告

### 3.6 Agent / OpenClaw / 插件

- `agents/openclaw.json5`、`agents/sync.sh`、`agents/workspace/AGENTS.md`、`SOUL.md`：profile `follvkit`、状态目录 `~/.openclaw-follvkit`、workspace 链接 `follvkit-profiles`、环境变量 `FOLLVKIT_*`
- `agents/tool-budget/`：插件 id `follvkit-tool-budget`、npm 包 `@follvkit/tool-budget`、RPC `follvkit.toolBudget.capability` / `follvkit.toolBudget.send`、事件 `follvkit_budget_*`、提示 `FollvKit tool budget`
- `follvkit/gateway_endpoint.py` 与测试：profile `follvkit` 哈希端口 `44944`（由解析器计算，不写死；旧 `46563` / `37289` 常量全部更新）；`docs`、README、`.env.example` 中的端口说明同步
- 第三方底座（OpenClaw / Codex / OpenCode / DeepSeek Harness / Hermes / Claude）名称未改

### 3.7 文档与品牌资产

- 更新活动文档：`README.md`、`README_EN.md`、`README_JA.md`、`PROJECT_IDENTITY.md`、`AGENTS.md`、`docs/UPSTREAM-NOTICES.md`、`CONTRIBUTING.md`、`docs/` 当前技术/用户文档、`WECHAT_OA_INTEGRATION.md`、`examples/`、`.github/`、`profiles/_template/README.md`、`skills/` 活动文档
- 保留不改：`LICENSE`、`CHANGELOG.md`、`docs/history/`、`docs/ACKNOWLEDGMENTS.md`（仅改技能元数据文件名 `FollvKit-META.md` 与适配署名中的旧品牌 -> FollvKit；上游链接与作者保留）、`docs/rename/` 既有 2026-12-09 历史记录、`rilooo.com`（仅在历史指南中作为外部域名保留）
- `docs/UPSTREAM-NOTICES.md`：保留上游 Easel、Apache-2.0、版权声明；更新本地项目名、唯一根目录与本次改名范围
- 文本品牌资产：`assets/brand/bird/*.svg`、`preview.html`、`README.md` 字标/说明改 FollvKit；位图不伪造像素替换

## 4. 验收执行记录

### 4.1 全仓扫描

```bash
git grep -I -i -l rilooo
git grep -I -i -n rilooo
```

- 已跟踪文件命中：10 个文件 / 178 处，均为历史迁移记录、历史工具、迁移测试、迁移模块/兼容段（逐条见 `docs/rename/remaining-references-follvkit.json`）
- 排除白名单后的活跃代码/配置/文档扫描：0 命中
- 全量工作树扫描（含 gitignore 用户数据/构建产物/报告）：95 个文本文件、24 个旧名文件名，全部登记于 `docs/rename/remaining-references-follvkit.json`
- 活跃文件之外保留的旧文件名：2 个 2026-12-09 历史报告、`scripts/migrate_to_rilooo.py`、`outputs/` 下尚未 `--apply` 的真实 `.rilooo*.json` / `.rilooo.lock`、`reports/` 历史快照与 `tmp/` 临时日志
- 新增文件 `docs/rename/remaining-references-follvkit.json`（95 个文件条目，24 个旧文件名，字段：`path`、`category`、`reason`、`occurrences`、`lines`）与 `binary_brand_media_needs_manual_review` 清单

### 4.2 技能与路径校验

| 命令 | 结果 |
|---|---|
| `.venv/bin/python scripts/validate_skills.py` | `OK: 122 skills and publisher execution contracts conform`（rc=0） |
| `.venv/bin/python scripts/validate_skill_commands.py` | `OK: 618 documented Python commands match their argparse schemas`（rc=0） |
| `.venv/bin/python scripts/validate_document_paths.py` | 本报告写入后通过（rc=0；1529+ 仓库路径，含新报告与 `remaining-references-follvkit.json`） |

### 4.3 Python 测试

```bash
.venv/bin/python -m pytest tests/ -q
```

- 基线（改名前同环境）：`95 failed, 2650 passed, 24 skipped`（106.42s）
- 改名后：`31 failed, 2722 passed, 24 skipped`（103.12s）
- 改名后 31 个失败全部是基线失败集合的子集：`tests/test_font_faces.py`（FFmpeg drawtext 字体路径）、`tests/test_real_lab_paper_video.py`（FFmpeg 解码帧 0）、`tests/test_setup_optional_harness.py`（PTY 权限）、`tests/test_setup_process_safety.py`、`tests/test_trend_collectors.py` / `test_trend_defense.py` / `test_trend_portability.py` / `test_trend_uploads.py`（子进程/超时/资源环境）
- 改名原本引入 8 个 toutiao 测试失败（新默认目录 `~/.follvkit-browser-profiles` 在测试里未沙箱化/登录态未打桩），已通过测试隔离修复到全绿（`tests/test_toutiao_web.py`、`tests/test_toutiao_publisher.py` 39 passed）
- 基线 95 个失败中，64 个在同环境复跑时通过（主要是继承环境变量 `RILOOO_CHAT_TRANSPORT` 触发的旧设置测试路径，以及瞬时趋势/子进程失败）；未修改这些测试的断言以放宽
- 新增 `tests/test_migrate_to_follvkit.py`：8 passed
- 改名相关定向回归（gateway 端口、dsh、skill library、文档路径、skills sync、harness workspace、installation、workspace resolution、openclaw path、runtime env、setup 静态检查、hermes、toutiao）：271 passed / 5 skipped

### 4.4 前端

| 命令 | 结果 |
|---|---|
| `node --test tests/frontend/*.test.mjs` | 486 tests / 486 pass / 0 fail（其中 browserStorageMigration 13/13） |
| `cd web/frontend && npm run build` | 成功（vite 8.1.4，dist 产物重建，仅 chunk >500kB 警告） |
| `cd web/frontend && npm run lint` | 0 errors / 4 warnings（TypeScript 类型检查 0 错误） |

- 构建后 `web/frontend/dist/index.html` 仅剩主题兼容段 `rilooo_theme` 一行；bundle 中旧名仅剩迁移模块常量 `[rilooo, easel]`，均已登记为 `migration-tool-build`

### 4.5 CLI 与新入口

| 命令 | 结果摘要 |
|---|---|
| `.venv/bin/follvkit --help` | 正常，命令树 `chat/doctor/gateway/ping/skill/usage/web`，标题 `FollvKit — 社媒内容工作流整合层 CLI` |
| `.venv/bin/python -m follvkit --help` | 正常，同上 |
| `.venv/bin/follvkit doctor` | **退出 0**；对话模式 `dsh` OK、dsh CLI OK、Python ≥3.10 OK、venv OK、FFmpeg OK、fastapi/uvicorn/sse_starlette/multipart OK、Web frontend build OK、Playwright Chromium OK、本机 agent CLI OK、`agents/openclaw.json5` OK、`skills/builtin/` OK、`scripts/gateway.sh` OK，结论 `✓ 环境就绪` |
| `.venv/bin/follvkit web --port 17860` | 启动成功；`GET /` → HTTP 200（页面标题 FollvKit），`GET /api/status` → HTTP 200（`gateway:true`，`runtime:dsh`，`skills:62`）；随后按端口查 PID 并 `kill`，端口不再监听，未留下常驻服务 |
| `.venv/bin/follvkit ping` | 入口与提示正常，但本环境 `dsh` 二进制不在 PATH（`bash: dsh: command not found`），输出 `dsh 连通性失败：Agent 协议连接已断开，请检查 CLI 登录、模型与版本`，退出 1；属环境缺失，非改名引入 |
| `.venv/bin/follvkit gateway status` | 未要求；本机未安装 openclaw CLI（见第 7 节） |

- Web 启动时打印警告 `浏览器登录态目录不可写：<用户主目录>/.follvkit-browser-profiles`，原因是验证进程运行在受限沙箱且新目录尚未由迁移脚本创建；真实终端运行会按权限创建。未修改用户真实目录
- Web 启动会在真实 `outputs/` 写入运行状态（`_harness/dsh-acp.yml` 注释头、`_sessions/harness/…`、`_sessions/web_sk-isolation.json`），属应用运行时既有行为，内容为应用合法运行产物，未做品牌全文替换

### 4.6 git 状态

```text
git status --short: 399 M + 27 R + 154 RM + 4 ?? = 584 条目
git diff --stat: 553 files changed, 2919 insertions(+), 2831 deletions(-)
```

- Worker 阶段未 commit、未 push、未 fetch、未改 remote、未切换分支；主管收尾后 HEAD `97ee21b`（main），`git status --porcelain=v1` 为 0 项
- 新未跟踪文件：`scripts/migrate_to_follvkit.py`、`tests/test_migrate_to_follvkit.py`、`docs/rename/remaining-references-follvkit.json`、`docs/rename/FollvKit-改名验收报告.md`
- 无删除的已跟踪文件（除 3 个旧名文件/空 `rilooo.egg-info` 为可再生构建产物）；旧 `rilooo.egg-info` 仅在本地删除（gitignore）

## 5. 数据保护与未执行项

- Worker 阶段未对真实 `outputs/` 执行 `--apply`；主管收尾已执行 `--apply`：23 项操作（18 个项目元数据改名、2 个 env 键、2 个 home 状态目录、1 个锁文件），退出 0；`.venv` 内旧绝对路径已修复，`.env` 备份与迁移 manifest 在 `<用户主目录>/.follvkit-migration-20261224/`
- 未改 `.env`（真实凭据文件未读/未改/未打印）；主管需在目录迁移后执行 `.venv/bin/python scripts/migrate_to_follvkit.py --apply` 迁移 `.env` 变量名与真实元数据
- 未修改/删除 `outputs/`、`output/`、`输出/`、`profiles/`、`config/`、`.playwright/`、`reports/`
- 未修改仓库外配置、Orca Bot 配置、`.env`、远端；未移动仓库目录（仍为 `<原项目根>`）
- 未操作 `~/.rilooo`、`~/.rilooo-browser-profiles` 真实目录（保留原状；dry-run 已列为计划迁移对象）
- 仓库外历史归档目录名（`RILOOO-M2-过程资产归档-20261220`）保留原样，未进入仓库

## 6. 需主管/Ray 后续处理的位图/视频品牌清单

按任务书未做像素伪造替换，仅改文件名/引用。以下媒体可能仍可见旧品牌文字或旧界面，需要后续重制或替换：

| 路径 | 说明 |
|---|---|
| `assets/icon.png`、`assets/icon-transparent.png`、`assets/icon-noword.png` | 迁移前重制的应用图标位图，可能含旧字标/图形 |
| `assets/readme/brand.png`、`assets/readme/brand-dark.png` | README 浅/深色字标位图 |
| assets/readme/poster.png | README 产品海报 |
| `assets/readme/features/*.png` | 功能截图 |
| `assets/readme/showcase/*`（jpg/png） | 展示截图/封面 |
| `web/static/follvkit-icon.png`、`web/static/follvkit-icon-transparent.png` | 仅文件名改为 follvkit，位图内容未重绘 |
| `web/static/showcase/*`（jpg/png/mp4） | 项目页展示媒体 |
| `.github/pr-assets/skill-gallery/*.jpg` | PR 展示截图（含 `brand-after.jpg`） |
| `assets/brand/bird/*.svg`、`preview.html` | 文本字标/说明已改 FollvKit；圆鸟图形为历史品牌标记，是否重设计由主管决定 |
| `assets/brand/bird/png/*` | 历史圆鸟标记位图，保留不重制 |
| `assets/readme/logos/*` | 上游/合作机构标识，保留原图（第三方署名） |
| `assets/readme/videos/*`（mp4）、缩略图 jpg | 演示视频可能显示旧品牌界面 |

完整机器清单见 `docs/rename/remaining-references-follvkit.json` 的 `binary_brand_media_needs_manual_review`。

> 公开版清理（RI-010）：上表所列旧品牌位图、上游演示视频、历史截图与海报已按清单删除或重制；新 FollvKit 字标与应用图标已生成，README 界面预览改用 `assets/readme/screens/` 下的自有界面截图。`assets/readme/logos/` 作为第三方/机构署名继续保留。

## 7. 未验证点与环境性失败

1. **真实用户数据迁移未执行 `--apply`**：仅用临时样例验证 apply/rollback/幂等/冲突；真实 `outputs/` 与三个 home 状态目录仍为旧名，待主管确认后执行 `scripts/migrate_to_follvkit.py --apply`。
2. **`.env` 未迁移**：真实 `.env` 仍为旧 `RILOOO_*` 键；主管执行迁移脚本的 `--apply` 会重命名变量并备份，未输出秘密值。
3. **目录迁移未执行**：仓库目录仍为 `<原项目根>`；`.venv` 内 `follvkit` editable 元数据当前指向旧目录，主管移动到 `<新项目根>` 后需重装 editable 包（本环境离线缺 `setuptools`，可用等价方式重建或等有 `setuptools` 环境 `pip install -e . --no-deps`）。
4. **dsh 连通性失败**：本机 PATH 无 `dsh`，`follvkit ping` 报 `dsh 连通性失败`；环境缺失，非改名引入。
5. **openclaw gateway / 预算插件 / Hermes 端到端未实跑**：本机未安装 `openclaw` 与 `hermes` CLI；插件、profile、端口解析有单元测试覆盖，但无真实运行时证据。
6. **31 个 Python 基线失败**：全部为 FFmpeg 字体/帧解码、PTY 权限、趋势采集子进程/超时等环境性失败，与改名无关；改名后未新增失败（新增 8 个 toutiao 回归已修复）。
7. **真实浏览器验收未重跑**：本轮用 node 单测 + 构建验证浏览器存储迁移；未用真实 Chrome 打开 `http://localhost:7860` 做 DOM/升级路径验收（任务是仓库内改名，按协议未扩大操作）。
8. **`vite build` 重新生成 `web/frontend/dist/`**（gitignore，不入 git；旧名仅剩迁移常量已有截止日期标注）。

## 8. 关键文件

- `docs/rename/remaining-references-follvkit.json`（本轮旧名逐条清单）
- `docs/rename/browser-storage-recovery.md`（浏览器存储迁移与恢复说明）
- `scripts/migrate_to_follvkit.py`、`tests/test_migrate_to_follvkit.py`（本轮一次性迁移工具与测试）
- `web/frontend/src/lib/browserStorageMigration.ts`、`tests/frontend/browserStorageMigration.test.mjs`（两代旧前缀一次性迁移模块与测试）
- `AGENTS.md`、`PROJECT_IDENTITY.md`、`docs/UPSTREAM-NOTICES.md`
- 历史保留：`docs/rename/Rilooo-改名验收报告.md`、`docs/rename/Rilooo-项目改名执行指南.md`、`docs/rename/remaining-references.json`、`scripts/migrate_to_rilooo.py`
