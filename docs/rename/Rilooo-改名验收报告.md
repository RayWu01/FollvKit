# Rilooo 改名验收报告

日期：2026-12-09（Asia/Shanghai）
执行者：DeepSeek Harness（本地代理）
依据：`docs/rename/Rilooo-项目改名执行指南.md`（历史迁移规格）

> **2026-12-09 品牌大小写更正**：产品展示名统一为 **Rilooo**（大写 R，其余小写）。技术标识保持既有约定：Python 包/CLI `rilooo`、环境变量前缀 `RILOOO_`、npm 包名小写、唯一目录路径 `<旧项目根>`（未再次移动）。技能元数据文件与验收文档文件名同步为 `Rilooo-META.md`、`Rilooo-*.md`。

## 0. 结论摘要

**状态：部分完成。** 核心改名（包名、CLI、环境变量、持久化数据、浏览器键、界面、技能、harness、最终目录）已完成并通过自动化测试与浏览器验收；仍有一部分能力因环境或安全边界未做真实端到端验证，见第 8 节。没有把未执行的事写成通过。

- 唯一生产根：`<旧项目根>`
- 唯一开发入口：同一目录；旧 `Easel/` 已不存在，没有第二个可运行副本。
- 启动：`cd "<旧项目根>" && .venv/bin/rilooo web`
- 当前运行地址：`http://localhost:7860`（保持原端口与原 origin）
- 旧 CLI `easel` 已不存在；新 CLI 为 `.venv/bin/rilooo`，`python -m rilooo` 可用。
- 未重新拉上游、未推送远端、未真实发布内容、未付费调用模型、未删除版权来源、未对用户作品做品牌全文替换。

## 1. 唯一根目录与身份

| 项 | 值 |
|---|---|
| 产品名 | Rilooo |
| Python 分发 / import / CLI | `rilooo` / `rilooo` / `rilooo` |
| 版本 | 0.3.0（沿用，不擅自升级） |
| 前端包名 | `rilooo-frontend` |
| 环境变量前缀 | `RILOOO_` |
| OpenClaw profile | `rilooo` |
| OpenClaw 默认状态目录 | `~/.openclaw-rilooo` |
| 浏览器登录态目录 | `~/.rilooo-browser-profiles` |
| 内容元数据 | `.rilooo.json` / `.rilooo-content.json` |
| 技能元数据 | `Rilooo-META.md` |
| 预算插件 | `rilooo-tool-budget` / `@rilooo/tool-budget` |
| 上游 | `ZJU-REAL/Easel`（Apache-2.0），remote 名 `upstream` |

开发约定与身份说明已落到根目录 `AGENTS.md`、`PROJECT_IDENTITY.md` 与 `docs/UPSTREAM-NOTICES.md`。

## 2. 分阶段变更

### 阶段 A：盘点、备份、基线

- 确认 `git rev-parse --show-toplevel` 为原 `Easel/`，`git status` 有 225 项改动（含 504 个未跟踪文件、删除文件、10 个已跟踪重命名前的文件）。
- 复核隐藏文件、软链接（无项目内软链接）、忽略目录（`.venv` 1.5G、`node_modules` 84M、`.playwright` 209M、`.git` 306M）、项目专属外部状态（`~/.easel-browser-profiles` 156M）。
- 记录解释器 Python 3.12.15、editable 安装路径、`easel` CLI、运行端口 7860、运行进程 cwd、执行引擎 `dsh`。
- 备份（生产目录之外、权限受限）：
  - `<仓外归档目录>/RILOOO-改名回滚备份-20261209-164612/`
  - `Easel/`：完整工作树（含未跟踪/删除前内容、`.env`、`.git`、用户数据），排除可再生的 `.venv`、`node_modules`、`.playwright`、`__pycache__`。
  - `external/easel-browser-profiles/`：项目专属浏览器登录态。
  - `meta/`：`git status`、worktree diff、tracked/untracked SHA-256、全 refs bundle、HEAD、remotes、pip freeze、Python 版本、`.env` 原件（600）、harness 配置、文件清单。
  - `post-migration/`：改名迁移、切换目录前的第二份快照。
  - 备份体积 2.5G，目录 700、`meta` 700、`.env` 备份 600。
- 备份校验：`rsync` 后 `diff -rq`（排除可再生目录）无差异；`git bundle verify` 报告完整历史；抽样恢复演练通过（内容项目 13 个文件、`.env`、`LICENSE` 的 SHA-256 与原件一致）。
- 基线：`pytest` 首次 2498 passed / 28 failed / 59 skipped；失败集中在趋势采集子进程/进程组、安装器交互、`gateway` 端口环境（首次运行时仍有旧服务与临时 lab 服务在跑）。前端 `npm run build` 通过（仅有 chunk 体积警告），`npm run lint` 2 warnings / 0 errors，`node --test` 373 passed。

### 阶段 B：源码、构建、CLI

- `easel/` → `rilooo/`（62 个 `.py`）。
- 三轮受控文本替换：改名约 480 个文件 / 2,746 处，品牌大小写更正 328 个文件 / 935 处；规则带词边界，`releaseLock` 未被误改；所有 `http(s)` URL 先占位保护，上游 GitHub 链接未被机械替换。
- `pyproject.toml`：`name=rilooo`、`[project.scripts] rilooo = "rilooo.cli:main"`、`include=["rilooo*"]`。
- 全量更新 imports、动态 import、模块字符串、monkeypatch 目标、logger/提示、测试断言。
- 环境变量 `EASEL_*` → `RILOOO_*`（含读写两端、白名单、子进程传递、shell/PowerShell）。新增小写 `rilooo_proxy` 兼容链已同步。
- 预算插件：`agents/tool-budget/package.json`、`openclaw.plugin.json`、`index.mjs`、`hooks.mjs`、`capability.mjs`、`send.mjs`、`verify_native_tool_budget.mjs` 同步为 `rilooo-*` / `rilooo.*` 方法名与事件名。
- 技能元数据：102 个 `EASEL-META.md` → `Rilooo-META.md`；`skill_library.py`、审计/验证脚本、目录索引同步。
- 前端：`package.json` / `package-lock.json` name 改为 `rilooo-frontend`；未升级依赖。
- 清理旧 `easel.egg-info`，重装 editable 包；venv 绝对路径、console script shebang、`.pth`/editable finder 在目录切换后统一修正并重装。

### 阶段 C：持久化数据与浏览器状态

- 新增一次性迁移工具 `scripts/migrate_to_rilooo.py`：`--dry-run`（默认）/ `--apply` / `--rollback`，幂等、冲突不覆盖、日志脱敏、manifest 可回滚。
- `.env`：`EASEL_PUBLISH_MODE` → `RILOOO_PUBLISH_MODE`、`EASEL_CHAT_TRANSPORT` → `RILOOO_CHAT_TRANSPORT`；7 个键全部保留、值哈希一致、权限保持 600、注释同步更新；旧键注释已清理。
- 内容元数据：9 个项目 × 2 个文件 = 18 个 `.easel.json`/`.easel-content.json` → `.rilooo*`；迁移前后逐文件 SHA-256 完全一致。
- 运行锁文件 `.easel.lock` → `.rilooo.lock`。
- 外部状态目录：`~/.easel-browser-profiles` → `~/.rilooo-browser-profiles`，8 个平台 profile 目录集合一致。
- 迁移记录（已迁至仓外归档）：`<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/migration-log.json`、`<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/migration-manifest-1796806881.json`（无密钥值）。
- 浏览器存储：新增 `web/frontend/src/lib/browserStorageMigration.ts`，在 React 渲染前把 `localStorage`/`sessionStorage` 的 `easel*` 键迁移到 `rilooo*`；主题在 `index.html` 预加载段先行兼容，避免首屏闪变；截止日期 2027-06-30。独立恢复工具 `scripts/browser_storage_migration.js` 与说明 `docs/rename/browser-storage-recovery.md`。
- 迁移模块只读取并迁移旧键，目标键已有值时保留新值并报告冲突；损坏 JSON 保留旧键作恢复副本。

### 阶段 D：界面、资产、Agent 身份

- 全部展示统一 Rilooo：页面标题、侧栏品牌、欢迎页、设置、错误边界、空状态、导出默认名、下载名、alt/title/aria-label、API 文档标题。
- 新图标：`rilooo-icon-transparent.png`、`rilooo-icon.png` 与 `assets/icon*.png`、`assets/readme/brand*.png` 已重制为简洁 Rilooo 字标（R + 三个圆点 / Rilooo 文字），不再使用旧画架 Logo；旧图未删除（保留在 Git 历史与备份中）。
- `web/static/main.html`、`onepage.html`、`index.html` 品牌与图标路径更新；静态页 CTA 指向本地应用 `/`，不再指向上游仓库。
- harness 注入：`AGENTS.md`、`SOUL.md`、`workspace.py`、`rpc.py`、`dsh.py`、`discovery.py`、`hermes.py` 等的新 brand、cwd、`RILOOO_ROOT`、工具路径同步；共享外部底座（OpenClaw/Codex/DSH/Hermes）名称未改。
- 技能同步产物：`Rilooo-META.md`、`rilooo-profiles` 链接常量、`agents/sync.sh`、`skills_sync.py` 同步；未改项目外其它 OpenClaw/Codex 工作区。
- 浏览器实测：14 个页面全部渲染，无 ErrorBoundary、无 404、无 console/page error；亮/暗主题切换并持久化；设置弹窗、`/onepage`、`/static/main.html` 均无旧品牌。

### 阶段 E：目录切换与外部入口

- 停止全部项目进程（含 7860 Web、临时 lab 服务），确认无旧 cwd 进程写入；`Easel/` → `RILOOO/`。
- venv 内 73 个含旧绝对路径的文件（console scripts、activate、`.pth`、editable finder、`pyvenv.cfg`）修正；重装 editable 包；`node_modules` 内旧路径同步修正；重建前端。
- 新根新增 `AGENTS.md`、`PROJECT_IDENTITY.md`；父目录新增 `Rilooo-项目入口.md`。
- 父目录两份旧名评审文件改名为 `Rilooo-画像设计提案-2026-12-07.md`、`Rilooo-结构评审报告-2026-12-07.md`（正文保留，顶部加历史说明）；父级 `docs/`、`实验台/` 的品牌与链接更新，实验台明确为辅助原型。
- 原改名执行指南移入 `docs/rename/Rilooo-项目改名执行指南.md`，加历史说明，登记为迁移文档。
- 历史报告 `Easel-安全加固说明.md`、`Easel-技能库优化报告.md` 移入 `docs/history/`，正文未改。
- Git remote：`origin` 改名 `upstream`，URL 仍为真实上游 `https://github.com/ZJU-REAL/Easel.git`；未创建新 origin、未推送。
- 未发现 launchd/plist、登录启动项、shell alias、桌面启动脚本指向本项目（唯一桌面内命中是项目自身 `setup.sh`）。

### 阶段 F：验收与证据

见第 3、4 节。

## 3. 验证结果

### 3.1 命令与测试

| 命令 | 结果 |
|---|---|
| `.venv/bin/python -m pytest tests/ -q` | **2546 passed, 39 skipped, 0 failed**（约 66s） |
| `node --test tests/frontend/*.test.mjs` | **382 passed, 0 failed** |
| `cd web/frontend && npm run build` | **成功**（tsc + vite build，仅有 chunk >500kB 警告） |
| `cd web/frontend && npm run lint` | **0 errors, 2 warnings**（与基线同类 hooks 依赖警告） |
| `.venv/bin/rilooo --help` | 正常，命令树 `chat/doctor/gateway/ping/skill/web` |
| `.venv/bin/python -m rilooo --help` | 正常 |
| `import rilooo` | `<旧项目根>/rilooo/__init__.py` |
| `.venv/bin/python -m pip show rilooo` | Name `rilooo`，editable 位置为新根 |
| `ls .venv/bin/easel` | 不存在 |
| `.venv/bin/rilooo ping` | `PONG`，`dsh` 连通性通过 |
| `.venv/bin/rilooo doctor` | Python/venv/前端构建/Playwright/agent CLI/workspace 均 OK；**FFmpeg FAIL**（见未完成项） |

基线对比：首次基线 28 failed / 2498 passed / 59 skipped，失败集中在趋势采集子进程/进程组、安装器交互与 gateway 端口；停止后台服务后复跑与改名后完整复跑均为 0 failed。其中 `gateway` 端口断言按新 profile 哈希从 37289 更新为 46563（预期变化，不是放宽测试）；趋势类失败复跑消失，未修改其测试逻辑。

### 3.2 运行进程与路径

- 7860 监听进程 cwd：`<旧项目根>`
- 进程命令：`RILOOO/.venv/bin/python RILOOO/web/app.py`
- 页面标题：`Rilooo`；HTTP 200。
- 重启验证：停止旧进程 → 重建前端 → 从新根重新启动 → 200/标题/进程 cwd 均正确。
- 旧 `easel` 命令、旧 `.venv/bin/easel`、旧 `Easel/` 目录均不存在；没有第二个可运行副本。

### 3.3 浏览器验收（真实 Chrome，headless）

- 升级路径：预置旧键 `easel_theme=dark`、`easel_page=dashboard`、`easel_onboarding_seen=1`、`easel_pending_turn:x` → 加载后旧键全部移除，新键 `rilooo_*` 存在，主题为 dark，无闪变。
- 新浏览器路径：无旧键 → 默认 light，品牌 Rilooo，无错误。
- 14 个页面：dashboard、chat、ideas、trends、breakdown、calendar、publish、publishLab、skills、outputs、media、accounts、profile、usage 全部渲染，无 ErrorBoundary。
- 品牌大小写：主界面、设置弹窗、`/onepage`、`/static/main.html` 均显示 `Rilooo`；DOM 中无 `RILOOO`（大小写误用）与 `Easel`。
- 网络：0 个 4xx/5xx；0 个 console error；0 个 page error。
- 截图（已迁至仓外归档）：`<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/screenshots/`（亮/暗、页面、设置、静态页）。
- 数据回读：`/api/status` 62 skills / 2 personas；`/api/outputs` 12 项；`/api/skills` 62；`/api/personas` 2。

### 3.4 数据完整性（迁移前备份 vs 迁移后）

| 项目 | 结果 |
|---|---|
| 内容项目集合 | 9 个，集合一致 |
| `.easel.json` vs `.rilooo.json` | 9/9 字节级 SHA-256 一致 |
| `.easel-content.json` vs `.rilooo-content.json` | 9/9 一致 |
| `outputs/` 文件数 | 1181 = 1181 |
| 用户作品文件 | 全部保留；仅 `.rilooo` 元数据重命名与运行缓存变化 |
| `_ideas.json` | SHA-256 一致 |
| `_sessions` 文件数 | 340 = 340 |
| `profiles/` 文件数 | 19 = 19（模板 README 品牌更新 +3 字节） |
| 技能元数据 | 102 = 102 |
| 浏览器登录 profile | 8 个目录，集合一致 |
| `.env` | 7 键、键集合映射一致、值哈希一致 |

运行期间变化的只有：`outputs/_harness/dsh-acp.yml` 注释头（Easel→Rilooo）与 `outputs/_trends_cache.json`（应用运行时刷新缓存）。完整对比见 `docs/rename/data-integrity.json`。

## 4. 迁移统计

| 项 | 数量 |
|---|---|
| 文本替换文件 / 命中 | 约 480 个文件 / 约 2,746 处 |
| Python 包文件 | 62 个 `.py` |
| 技能元数据改名 | 102 |
| 内容元数据改名 | 18（9 项目 × 2） |
| `.env` 变量改名 | 2（共 7 键，值全部保留） |
| 外部状态目录改名 | 1（8 个平台 profile） |
| 锁文件改名 | 1 |
| 旧图标替换 | 3 个应用图标 + 2 个 README 字标 |
| 父目录文件/链接更新 | 2 个评审文件改名；`docs/` 5 个文件、`实验台` 8 个文件更新 |
| 品牌大小写更正 | 328 个文本文件 / 935 处 `RILOOO`→`Rilooo`；另改名 102 个 `Rilooo-META.md` 文件名 |
| Git remote | `origin` → `upstream`，未推送 |

## 5. 旧名称残留与保留理由

机器可读清单：`docs/rename/remaining-references.json`（72 个文件；逐条记录路径、行号、类别、理由）。

汇总：

| 类别 | 文件数 | 说明 |
|---|---|---|
| `user-content` | 39 | `outputs/`、`output/` 下的历史聊天、日志、发布产物、临时浏览器 profile；按规格不做品牌全文替换 |
| `migration-record` | 8 | `docs/rename/` 的迁移记录、指南、验收证据 |
| `history` | 6 | `CHANGELOG`、`docs/history`，以及已迁至仓外归档的 `<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/reports/`、`<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/superpowers/` |
| `legal-attribution` | 6 | `docs/ACKNOWLEDGMENTS.md`、`docs/UPSTREAM-NOTICES.md`、第三方 `NOTICE`、法定来源元数据 |
| `migration-tool` | 5 | 数据迁移工具、浏览器迁移模块、迁移测试、`index.html` 主题兼容段 |
| `upstream-attribution` | 3 | README 的来源声明与历史素材说明中的旧名 |
| `migration-policy-doc` | 2 | `AGENTS.md`、`PROJECT_IDENTITY.md` 中说明旧名例外/禁止回退的规则 |
| `migration-tool-build` | 2 | 构建产物中仅剩的迁移常量（有截止日期） |
| `false-positive` | 1 | `web/frontend/src/lib/api.ts` 的 DOM API `releaseLock` 子串 |

**品牌展示与正常运行逻辑的未解释命中为 0**。旧文件名 3 个：2 个历史报告（`docs/history/`）与 1 个历史发布压缩包（`outputs/_publish/manual/easel-xiaohongshu-*.zip`，用户产物，未改名）。旧绝对路径只出现在上述历史/用户内容/迁移记录中。

保留的版权来源：`LICENSE`（未修改）、`docs/ACKNOWLEDGMENTS.md`（上游作者与项目链接保留）、`docs/UPSTREAM-NOTICES.md`、各技能 `Rilooo-META.md` 与 `NOTICE`、Git 历史。第三方名称 OpenClaw/Codex/OpenCode/DeepSeek Harness/Hermes/Claude 与各平台名未改。

## 6. 外部入口

| 入口 | 状态 |
|---|---|
| Shell rc / alias | 未发现引用（`~/.zshrc` 等无命中） |
| launchd / 登录启动项 | 未发现指向本项目的 plist |
| 桌面启动脚本 | 未发现本项目启动脚本（项目自身 `setup.sh` 除外） |
| 父目录入口文档 | 已新增 `Rilooo-项目入口.md`，旧的评审文件与 `实验台` 链接已更新 |
| Git remote | `origin` → `upstream`，只用于溯源；未推送、未新建远端 |
| 旧 DSH/Codex 历史会话缓存 | `~/.dsh/storages/session_projcache/` 与 `~/.codex/sessions/` 仍含旧 cwd 字符串；属于历史会话记录，未改写。新会话会使用新根；若要续聊旧 Codex 会话，请在会话里确认工作目录。 |
| 编辑器项目入口 | 未发现 workspace 文件指向旧目录；如编辑器仍显示旧路径，重新打开 `RILOOO/` 即可（无权限阻塞项） |
| DSH Web GUI | 本任务运行在父目录 workspace，与 Rilooo 项目目录分离，不受移动影响 |
| 父目录 `rilooo-website/` | 2026-12-09 16:55 出现的本地占位页（“产品正在开发中”），不是本次迁移创建的，也不是可运行项目副本；未修改、未部署。若不需要可自行删除。 |

## 6.1 提交与远端

本次改名**没有提交 Git、没有推送远端**。工作区里 `git mv` 形成的包目录重命名处于已暂存状态，其余改动仍在工作区；`LICENSE` 未修改。请勿在没有确认前执行 `git reset --hard` 或 `git checkout -- .`，否则会覆盖本次改名与用户原有未提交修改。

## 7. 回滚

备份位置：`<仓外归档目录>/RILOOO-改名回滚备份-20261209-164612/`

已验证的回滚范围：完整工作树（含未跟踪/删除前内容、`.env`、`.git`、用户数据）、外部浏览器 profile、Git 全 refs bundle、样例内容项目与 `.env`/`LICENSE` 的逐文件哈希。

```bash
BK="<仓外归档目录>/RILOOO-改名回滚备份-20261209-164612"
# 1) 停进程
pkill -f 'RILOOO/.venv/bin/rilooo web' || true
# 2) 移开新目录，恢复旧目录
mv "<旧项目根>" "<旧项目根>.failed-$(date +%s)"
rsync -a "$BK/Easel/" "<旧项目根>/"
# 3) 恢复旧 .env（600）与旧浏览器登录态目录名
cp "$BK/meta/env-original-backup" "<旧项目根>/.env" && chmod 600 "<旧项目根>/.env"
mv ~/.rilooo-browser-profiles ~/.rilooo-browser-profiles.migrated 2>/dev/null || true
rsync -a "$BK/external/easel-browser-profiles/" ~/.easel-browser-profiles/
# 4) 重建可再生环境（备份不含 .venv/node_modules）
cd "<旧项目根>" && python3 -m venv .venv && .venv/bin/python -m pip install -e .
```

说明：
- 备份不含 `.venv`、`node_modules`、`.playwright`（可再生）；`.git` 已在备份中，也可用 `git clone "$BK/meta/easel-all-refs.bundle"` 重建。
- 数据迁移可用 `python scripts/migrate_to_rilooo.py --rollback <仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/migration-manifest-1796806881.json` 反向执行（manifest 与 env 备份路径均已指向仓外归档目录）。
- 浏览器旧值如需回滚：迁移模块遇到冲突会保留旧键；独立工具 `scripts/browser_storage_migration.js` 可重跑。

## 8. 未完成 / 未覆盖事项（如实列明）

1. **真实用户浏览器的存储迁移尚未由用户本人触发。** 迁移模块已就位（截止 2027-06-30），在 Rilooo 首次打开时自动执行；本次只在真实 Chrome 的等价 origin 上验证。按指南“迁移成功后移除运行包逻辑”的要求，模块尚未移除——因为用户的主浏览器尚未实际加载过一次。若希望立即完成，可在 `http://localhost:7860/` 打开一次页面，确认 `rilooo_theme` 等键存在后再移除模块；或在 Console 运行独立恢复工具。
2. **OpenClaw gateway / 预算插件 / agents 同步未做端到端实跑。** 本机未安装 `openclaw` CLI；`rilooo gateway status` 正确提示 dsh 无需 gateway。预算插件与技能同步有单元测试覆盖，但没有真实 OpenClaw 运行时证据。
3. **平台账号在线校验不可用。** `/api/accounts/*/whoami` 返回 502，原因是小红书等平台网络超时/风控（子进程自报“网络超时或维护页”），不是品牌改名导致；8 个登录态 profile 目录完整保留。未做真实登录、真实发布或账号状态修改。
4. **FFmpeg 缺失。** `rilooo doctor` 报 FAIL（媒体处理需要 FFmpeg），属于迁移前既存环境问题；未安装系统级 FFmpeg，因此音频/视频技能未做端到端。
5. **未重跑安装向导。** 按指南要求避免重置用户配置；没有验证“全新安装”会创建全新数据的路径，只验证了既有数据升级路径与新浏览器路径。
6. **未做付费模型调用。** 未用真实模型 Key 做端到端对话；`rilooo ping` 只验证了 dsh 连通性。
7. **旧 DSH/Codex 历史会话缓存**仍记录旧 cwd（历史记录，未改写）；新会话使用新根。如需续聊旧会话，建议新建对话。
8. **发布功能只做页面渲染与只读检查**，未做真实发布/mock 发布流程；按要求不真实发布内容。

## 9. 关键文件

- `AGENTS.md`、`PROJECT_IDENTITY.md`
- `docs/UPSTREAM-NOTICES.md`
- `docs/rename/Rilooo-项目改名执行指南.md`（历史规格）
- `docs/rename/remaining-references.json`（旧名逐条清单）
- `docs/rename/data-integrity.json`（迁移前后数据对比）
- `docs/rename/browser-acceptance-v2.json`
- `docs/rename/browser-storage-recovery.md`
- `<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/migration-log.json`、`<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/migration-manifest-1796806881.json`（已迁至仓外归档）
- `<仓外归档目录>/RILOOO-M2-过程资产归档-20261220/docs/rename/screenshots/`（已迁至仓外归档）
